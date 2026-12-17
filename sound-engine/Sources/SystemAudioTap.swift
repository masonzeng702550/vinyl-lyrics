import Foundation
import CoreAudio
import AVFoundation
import os

/// Routes *system* audio through ``RealtimeDSP`` so the effects are applied to
/// everything you hear, then out to the current output device (headphones or speakers).
public protocol SystemAudioRouter: AnyObject {
    var isActive: Bool { get }
    /// Begin processing. Throws if the platform/toolchain can't provide a tap.
    func start() throws
    func stop()
    /// Diagnostic: when true, a 440 Hz tone is played to the output instead of
    /// the processed system audio — isolates the output path.
    var testTone: Bool { get set }
}

public extension SystemAudioRouter {
    var testTone: Bool { get { false } set { } }
}

public enum SystemAudioError: Error, CustomStringConvertible {
    case unsupported          // built without the process-tap path / OS too old
    case coreAudio(OSStatus)
    public var description: String {
        switch self {
        case .unsupported:
            return "System-wide audio needs a process tap (macOS 14.2+) — build with --audio on a 14.2+ SDK."
        case let .coreAudio(s): return "Core Audio error \(s)"
        }
    }
}

public enum SystemAudio {
    /// Returns the best available router for this build/OS. Without the
    /// `PROCESS_TAP` build flag (or below macOS 14.2) this is a no-op router
    /// that reports `isActive == false`, so the rest of the app is unaffected.
    public static func makeRouter(dsp: RealtimeDSP) -> SystemAudioRouter {
        #if PROCESS_TAP
        if #available(macOS 14.2, *) { return ProcessTapRouter(dsp: dsp) }
        #endif
        return UnavailableRouter()
    }
}

/// Fallback used on 13.x SDK builds or pre-14.2 systems.
final class UnavailableRouter: SystemAudioRouter {
    var isActive: Bool { false }
    func start() throws { throw SystemAudioError.unsupported }
    func stop() {}
}

/// Single-producer / single-consumer float ring buffer. The capture IO proc
/// writes; the playback render block reads. Non-atomic indices are fine here
/// (aligned Int load/store on arm64) for a best-effort audio path.
final class FloatRing {
    private let buf: UnsafeMutablePointer<Float>
    private let cap: Int
    private var w = 0, r = 0
    init(capacity: Int) {
        cap = capacity
        buf = .allocate(capacity: capacity)
        buf.initialize(repeating: 0, count: capacity)
    }
    deinit { buf.deallocate() }

    func write(_ p: UnsafePointer<Float>, _ n: Int) {
        for i in 0..<n { buf[w] = p[i]; w = (w + 1) % cap }
    }
    /// Fills `dst` with up to `n` samples; returns how many were available.
    func read(_ dst: UnsafeMutablePointer<Float>, _ n: Int) -> Int {
        var got = 0
        while got < n && r != w { dst[got] = buf[r]; r = (r + 1) % cap; got += 1 }
        return got
    }

    /// 丟掉所有還沒播的資料（重新開始時用，避免播到舊聲音）。
    func reset() { r = w }

    /// 複製最多 `n` 個樣本但不取走；回傳實際複製的數量。
    func peek(_ dst: UnsafeMutablePointer<Float>, _ n: Int) -> Int {
        var got = 0, i = r
        while got < n && i != w { dst[got] = buf[i]; i = (i + 1) % cap; got += 1 }
        return got
    }

    /// 取走 `n` 個樣本（不超過已有的量）。
    func skip(_ n: Int) { r = (r + Swift.min(n, available)) % cap }

    /// Buffered sample count (the source of latency).
    var available: Int { (w - r + cap) % cap }

    /// Bound latency: if the backlog exceeds `hard`, drop the oldest samples so
    /// only `soft` remain. Consumer-side only (touches `r`), so it's safe to
    /// call from the render thread. Hysteresis (soft < hard) avoids constant
    /// trimming. This keeps output latency low despite capture/output drift.
    func capLatency(soft: Int, hard: Int) {
        if available > hard { r = (w - soft + cap) % cap }
    }
}

#if PROCESS_TAP
// Requires the macOS 14.2+ SDK (full Xcode 15+); compiled only with -D PROCESS_TAP.
//
// Decoupled design: the tap (excluding our own process, muted) captures the
// system mix into a ring buffer; an AVAudioEngine plays the processed audio to
// the default output device through the normal playback path — which reliably
// drives the hardware (including Bluetooth headphones), unlike feeding an
// aggregate device's IO proc directly.

@available(macOS 14.2, *)
final class ProcessTapRouter: SystemAudioRouter {
    private let dsp: RealtimeDSP
    private var tapID: AudioObjectID = 0
    private var aggregateID: AudioObjectID = 0
    private var ioProcID: AudioDeviceIOProcID?

    private let engine = AVAudioEngine()
    private var sourceNode: AVAudioSourceNode?
    let ring = FloatRing(capacity: 192_000 * 2)        // 0.5–4 s stereo
    private let scratch = UnsafeMutablePointer<Float>.allocate(capacity: 8_192 * 2)
    private var rate = 48_000.0                                 // 實際取樣率（看 tap 的格式）

    // 播放端：聲音原封不動地播（不做內插，高音不會變悶）。抓取和播放的時脈
    // 會有一點點誤差，舊做法是緩衝太多就直接丟掉 20 ms（會「啪」一聲）、
    // 不夠就塞 0（也會「啪」）。現在緩衝慢慢偏掉時，只跳過或重播 1 ms，
    // 並用 2 ms 交叉淡化接起來；真的斷音時淡出、補滿後淡入。只在播放執行緒用。
    private let rsTmp = UnsafeMutablePointer<Float>.allocate(capacity: 8_192 * 2)
    private var fillAvg = 0.0, cooldown = 0
    private(set) var splices = 0, underruns = 0
    private var primed = false, fadeIn = 1.0
    private var lastL: Float = 0, lastR: Float = 0

    private(set) var isActive = false
    var testTone = false
    private var tonePhase = 0.0
    private let log = Logger(subsystem: "com.vinyllyrics.sound", category: "tap")
    private let debugStats = ProcessInfo.processInfo.environment["DEBUG_TAP"] == "1"
    private var cbIn = 0, cbOut = 0
    private var inPeak: Float = 0, outPeak: Float = 0
    private var statsTimer: DispatchSourceTimer?
    private var watchdog: DispatchSourceTimer?
    private var restarting = false

    init(dsp: RealtimeDSP) {
        self.dsp = dsp
        // 換輸出裝置（接上或拔掉耳機、AirPods 斷線）時 AVAudioEngine 會自己停掉，
        // 但系統聲音仍被 tap 靜音，結果就是完全沒聲音。這時要整個重新接一次。
        NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange,
                                               object: engine, queue: .main) { [weak self] _ in
            self?.scheduleRestart("output device changed")
        }
    }
    deinit { scratch.deallocate(); rsTmp.deallocate() }

    func start() throws {
        guard !isActive else { return }
        log.info("starting decoupled routing")

        // 1. Tap the global mix, muted, EXCLUDING our own process so our
        //    playback isn't re-captured (no feedback loop) or muted.
        let selfObj = try selfProcessObject()
        let desc = CATapDescription(stereoGlobalTapButExcludeProcesses: [selfObj])
        desc.muteBehavior = .muted
        desc.isPrivate = true
        desc.name = "Vinyl Sound Tap"
        try check(AudioHardwareCreateProcessTap(desc, &tapID))
        rate = tapSampleRate() ?? 48_000
        dsp.setSampleRate(rate)
        ring.reset()
        primed = false; fillAvg = 0; cooldown = 0

        // 2. Aggregate device containing ONLY the tap (a capture endpoint).
        let aggUID = "com.vinyllyrics.sound.tap.\(ProcessInfo.processInfo.processIdentifier)"
        let description: [String: Any] = [
            kAudioAggregateDeviceNameKey as String: "Vinyl Sound Capture",
            kAudioAggregateDeviceUIDKey as String: aggUID,
            kAudioAggregateDeviceIsPrivateKey as String: true,
            kAudioAggregateDeviceTapListKey as String: [
                [kAudioSubTapUIDKey as String: desc.uuid.uuidString,
                 kAudioSubTapDriftCompensationKey as String: true]
            ],
            kAudioAggregateDeviceTapAutoStartKey as String: true
        ]
        try check(AudioHardwareCreateAggregateDevice(description as CFDictionary, &aggregateID))
        setBufferFrameSize(aggregateID, 256)   // small capture buffer → lower latency

        // 3. Capture IO proc: tap → DSP → ring.
        try check(AudioDeviceCreateIOProcIDWithBlock(&ioProcID, aggregateID, nil) { [weak self] _, inData, _, _, _ in
            self?.capture(inData)
        })
        try check(AudioDeviceStart(aggregateID, ioProcID))

        // 4. Playback through AVAudioEngine to the default output device.
        try startPlayback()

        isActive = true
        startWatchdog()
        log.info("decoupled routing active")
        if debugStats { startStatsTimer() }
    }

    func stop() {
        statsTimer?.cancel(); statsTimer = nil
        watchdog?.cancel(); watchdog = nil
        engine.stop()
        if let s = sourceNode { engine.detach(s); sourceNode = nil }
        if let procID = ioProcID, aggregateID != 0 {
            AudioDeviceStop(aggregateID, procID)
            AudioDeviceDestroyIOProcID(aggregateID, procID)
        }
        if aggregateID != 0 { AudioHardwareDestroyAggregateDevice(aggregateID) }
        if tapID != 0 { AudioHardwareDestroyProcessTap(tapID) }
        ioProcID = nil; aggregateID = 0; tapID = 0; isActive = false
        log.info("routing stopped")
    }

    // MARK: Recovery

    /// 重新建立 tap 和播放，讓聲音改送到現在的預設輸出裝置。
    private func scheduleRestart(_ reason: String) {
        guard isActive, !restarting else { return }
        restarting = true
        NSLog("[VinylSound] restarting routing: \(reason)")
        // 等裝置切換完成再重接，太快會拿到舊的格式
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
            guard let self else { return }
            self.restarting = false
            guard self.isActive else { return }
            self.stop()
            do { try self.start() } catch {
                NSLog("[VinylSound] restart failed: \(error)")
            }
        }
    }

    /// 保險：播放引擎不明原因停掉時（沒有收到通知），兩秒內自動接回去。
    private func startWatchdog() {
        let t = DispatchSource.makeTimerSource(queue: .main)
        t.schedule(deadline: .now() + 2, repeating: 2)
        t.setEventHandler { [weak self] in
            guard let self, self.isActive, !self.engine.isRunning else { return }
            self.scheduleRestart("playback engine stopped")
        }
        t.resume()
        watchdog = t
    }

    // MARK: Capture

    private func capture(_ inData: UnsafePointer<AudioBufferList>) {
        let list = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: inData))
        guard list.count > 0, let p = list[0].mData?.assumingMemoryBound(to: Float.self) else { return }
        let ch = Swift.max(1, Int(list[0].mNumberChannels))
        let frames = (Int(list[0].mDataByteSize) / MemoryLayout<Float>.size) / ch
        if ch >= 2 {
            dsp.processInterleavedStereo(p, frames: frames)
            ring.write(p, frames * 2)
        } else {
            dsp.process(left: p, right: nil, frames: frames)
            // Duplicate mono to interleaved stereo for the ring.
            for f in 0..<frames where f * 2 + 1 < 8_192 * 2 {
                scratch[f * 2] = p[f]; scratch[f * 2 + 1] = p[f]
            }
            ring.write(scratch, frames * 2)
        }
        if debugStats {
            cbIn += 1
            var m: Float = 0; for i in 0..<(frames * ch) { m = Swift.max(m, abs(p[i])) }
            inPeak = m
        }
    }

    // MARK: Playback

    private func startPlayback() throws {
        let outFormat = engine.outputNode.outputFormat(forBus: 0)
        let srcFormat = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2)!
        let src = AVAudioSourceNode(format: srcFormat) { [weak self] _, _, frameCount, abl in
            self?.render(Int(frameCount), abl)
            return noErr
        }
        sourceNode = src
        engine.attach(src)
        engine.connect(src, to: engine.mainMixerNode, format: srcFormat)
        engine.connect(engine.mainMixerNode, to: engine.outputNode, format: outFormat)
        try engine.start()
    }

    /// AVAudioSourceNode render: planar stereo (deinterleaved float).
    private func render(_ frames: Int, _ abl: UnsafeMutablePointer<AudioBufferList>) {
        let out = UnsafeMutableAudioBufferListPointer(abl)
        guard out.count >= 2,
              let l = out[0].mData?.assumingMemoryBound(to: Float.self),
              let r = out[1].mData?.assumingMemoryBound(to: Float.self) else { return }

        if testTone {
            let inc = 2.0 * Double.pi * 440.0 / rate
            for f in 0..<frames {
                let s = Float(sin(tonePhase) * 0.2)
                tonePhase += inc; if tonePhase > 2 * .pi { tonePhase -= 2 * .pi }
                l[f] = s; r[f] = s
            }
            return
        }

        resample(frames, l, r)
        if debugStats {
            cbOut += 1
            var m: Float = 0; for f in 0..<frames { m = Swift.max(m, abs(l[f])) }
            outPeak = m
        }
    }

    /// 從 ring 拿 `frames` 個立體聲樣本，原樣輸出；必要時做一次很短的接合。
    func resample(_ frames: Int, _ l: UnsafeMutablePointer<Float>, _ r: UnsafeMutablePointer<Float>) {
        // 目標緩衝 20 ms，但至少要能撐過兩次播放回呼（裝置緩衝大時自動加大）
        let target = Swift.max(Int(rate * 0.02), frames * 2)
        let kMin = Swift.max(1, Int(rate * 0.0005))       // 接合時跳過／重播 0.5–1.5 ms，
        let kMax = Swift.max(kMin + 1, Int(rate * 0.0015)) // 挑波形最吻合的長度
        let m = Swift.max(2, Int(rate * 0.002))           // 2 ms 交叉淡化
        guard frames + kMax <= 8_192 else { fadeOut(from: 0, frames, l, r); return }
        var avail = ring.available / 2

        if !primed {
            if avail < target { fadeOut(from: 0, frames, l, r); return }
            // 開始播之前把多的丟掉，延遲一開始就是 20 ms（之後淡入，不會有爆音）
            ring.capLatency(soft: target * 2, hard: target * 2)
            avail = ring.available / 2
            primed = true; fadeIn = 0; fillAvg = Double(avail); cooldown = 0
        }
        // 累積太多（剛開始、電腦很忙或休眠後）：先淡出，下一塊重新對齊再淡入
        if avail > target * 4 {
            primed = false
            fadeOut(from: 0, frames, l, r)
            return
        }
        fillAvg += (Double(avail) - fillAvg) * 0.02
        if cooldown > 0 { cooldown -= 1 }

        let have = ring.peek(rsTmp, (frames + kMax) * 2) / 2
        var mode = 0                                       // 1 跳過、-1 重播、0 原樣
        if cooldown == 0 && frames >= 2 * kMax + m {
            if fillAvg > Double(target) * 1.6 && have >= frames + kMax { mode = 1 }
            else if fillAvg < Double(target) * 0.75 && have >= frames - kMin { mode = -1 }
        }
        if mode == 0 && have < frames {
            // 不夠播：播完有的，剩下淡出，等緩衝補滿
            for f in 0..<have { l[f] = rsTmp[2 * f]; r[f] = rsTmp[2 * f + 1] }
            if have > 0 { lastL = l[have - 1]; lastR = r[have - 1] }
            ring.skip(have * 2)
            primed = false; underruns += 1
            fadeOut(from: have, frames, l, r)
            return
        }

        @inline(__always) func put(_ f: Int, _ a: Int, _ b: Int, _ w: Float) {
            // w = 0 用 a，w = 1 用 b
            l[f] = rsTmp[2 * a] * (1 - w) + rsTmp[2 * b] * w
            r[f] = rsTmp[2 * a + 1] * (1 - w) + rsTmp[2 * b + 1] * w
        }
        /// 找 k，讓 x[base+i] 和 x[base+k+i] 在淡化範圍內最像（避免接合時相位打架）
        func bestShift(_ base: Int, _ limit: Int) -> Int {
            var best = kMin, bestScore = -Double.infinity
            for k in kMin...Swift.min(kMax, limit) {
                var dot = 0.0, e = 1e-12
                for i in 0..<m {
                    let a0 = Double(rsTmp[2 * (base + i)] + rsTmp[2 * (base + i) + 1])
                    let a1 = Double(rsTmp[2 * (base + k + i)] + rsTmp[2 * (base + k + i) + 1])
                    dot += a0 * a1; e += a1 * a1
                }
                let score = dot / e.squareRoot()
                if score > bestScore { bestScore = score; best = k }
            }
            return best
        }

        if mode == 1 {
            // 跳過 k：開頭 m 個樣本從原位置淡到 +k 的位置
            let k = bestShift(0, have - frames)
            for f in 0..<m { put(f, f, f + k, Float(f + 1) / Float(m + 1)) }
            for f in m..<frames { l[f] = rsTmp[2 * (f + k)]; r[f] = rsTmp[2 * (f + k) + 1] }
            ring.skip((frames + k) * 2)
            splices += 1; cooldown = 25
        } else if mode == -1 {
            // 重播 k：播到 j 之後，從 j 淡回 j-k 的位置，接著照播
            let j = kMax
            var k = kMin, bestScore = -Double.infinity      // 找 x[j-k+i] 和 x[j+i] 最像的 k
            for c in kMin...kMax {
                var dot = 0.0, e = 1e-12
                for i in 0..<m {
                    let a0 = Double(rsTmp[2 * (j + i)] + rsTmp[2 * (j + i) + 1])
                    let a1 = Double(rsTmp[2 * (j - c + i)] + rsTmp[2 * (j - c + i) + 1])
                    dot += a0 * a1; e += a1 * a1
                }
                let score = dot / e.squareRoot()
                if score > bestScore { bestScore = score; k = c }
            }
            for f in 0..<j { l[f] = rsTmp[2 * f]; r[f] = rsTmp[2 * f + 1] }
            for i in 0..<m { put(j + i, j + i, j - k + i, Float(i + 1) / Float(m + 1)) }
            for f in (j + m)..<frames { l[f] = rsTmp[2 * (f - k)]; r[f] = rsTmp[2 * (f - k) + 1] }
            ring.skip((frames - k) * 2)
            splices += 1; cooldown = 25
        } else {
            for f in 0..<frames { l[f] = rsTmp[2 * f]; r[f] = rsTmp[2 * f + 1] }
            ring.skip(frames * 2)
        }
        if fadeIn < 1 {
            let step = 1.0 / (rate * 0.01)                  // 10 ms 淡入
            for f in 0..<frames {
                fadeIn = Swift.min(1, fadeIn + step)
                l[f] *= Float(fadeIn); r[f] *= Float(fadeIn)
            }
        }
        lastL = l[frames - 1]; lastR = r[frames - 1]
    }

    /// 從最後一個樣本平滑降到 0，不會「啪」一聲。
    private func fadeOut(from start: Int, _ frames: Int, _ l: UnsafeMutablePointer<Float>, _ r: UnsafeMutablePointer<Float>) {
        let len = Swift.max(1, Int(rate * 0.005))
        for f in start..<frames {
            let k = Float(Swift.max(0, len - (f - start))) / Float(len)
            l[f] = lastL * k; r[f] = lastR * k
        }
        lastL = 0; lastR = 0
    }

    private func tapSampleRate() -> Double? {
        var asbd = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        var addr = AudioObjectPropertyAddress(mSelector: kAudioTapPropertyFormat,
                                              mScope: kAudioObjectPropertyScopeGlobal,
                                              mElement: kAudioObjectPropertyElementMain)
        guard AudioObjectGetPropertyData(tapID, &addr, 0, nil, &size, &asbd) == noErr,
              asbd.mSampleRate > 8_000 else { return nil }
        return asbd.mSampleRate
    }

    // MARK: Helpers

    private func setBufferFrameSize(_ dev: AudioObjectID, _ frames: UInt32) {
        var v = frames
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyBufferFrameSize,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain)
        _ = AudioObjectSetPropertyData(dev, &addr, 0, nil,
                                       UInt32(MemoryLayout<UInt32>.size), &v)  // best-effort
    }

    private func selfProcessObject() throws -> AudioObjectID {
        var pid = getpid()
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyTranslatePIDToProcessObject,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain)
        var obj = AudioObjectID(0)
        var size = UInt32(MemoryLayout<AudioObjectID>.size)
        try check(AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject),
                                             &addr, UInt32(MemoryLayout<pid_t>.size), &pid,
                                             &size, &obj))
        return obj
    }

    private func startStatsTimer() {
        let t = DispatchSource.makeTimerSource(queue: .global())
        t.schedule(deadline: .now() + 1, repeating: 1)
        t.setEventHandler { [weak self] in
            guard let self = self else { return }
            let latencyMs = Double(self.ring.available / 2) / (self.rate / 1000)
            let line = "cbIn=\(self.cbIn) cbOut=\(self.cbOut) inPeak=\(self.inPeak) outPeak=\(self.outPeak) bufMs=\(String(format: "%.1f", latencyMs)) tone=\(self.testTone)\n"
            let path = (NSHomeDirectory() as NSString).appendingPathComponent("vinyl_sound_tap_stats.txt")
            try? line.write(toFile: path, atomically: true, encoding: .utf8)
        }
        t.resume()
        statsTimer = t
    }

    private func check(_ status: OSStatus) throws {
        if status != noErr { throw SystemAudioError.coreAudio(status) }
    }
}
#endif
