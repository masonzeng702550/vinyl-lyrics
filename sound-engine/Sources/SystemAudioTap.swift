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
    private let ring = FloatRing(capacity: 48_000 * 2)         // ~0.5 s stereo
    private let scratch = UnsafeMutablePointer<Float>.allocate(capacity: 8_192 * 2)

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
    deinit { scratch.deallocate() }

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
        let srcFormat = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 2)!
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
            let inc = 2.0 * Double.pi * 440.0 / 48_000.0
            for f in 0..<frames {
                let s = Float(sin(tonePhase) * 0.2)
                tonePhase += inc; if tonePhase > 2 * .pi { tonePhase -= 2 * .pi }
                l[f] = s; r[f] = s
            }
            return
        }

        // Keep latency low: drop backlog beyond ~40 ms down to ~20 ms.
        ring.capLatency(soft: 1_920, hard: 3_840)

        // Pull interleaved stereo from the ring and deinterleave to L/R.
        let want = Swift.min(frames * 2, 8_192 * 2)
        let got = ring.read(scratch, want)
        for f in 0..<frames {
            l[f] = (f * 2 < got) ? scratch[f * 2] : 0
            r[f] = (f * 2 + 1 < got) ? scratch[f * 2 + 1] : 0
        }
        if debugStats {
            cbOut += 1
            var m: Float = 0; for f in 0..<frames { m = Swift.max(m, abs(l[f])) }
            outPeak = m
        }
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
            let latencyMs = Double(self.ring.available / 2) / 48.0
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
