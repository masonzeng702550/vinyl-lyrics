import Foundation

/// Real-time-safe DSP shared by the live engine and the system-audio tap.
///
/// Per-sample chain: low-shelf **bass** + **harmonic** drive → stereo **width**
/// → **space** (room-scaled feedback delay) → loudness guard → sleep fade →
/// auto-headroom + trim → soft-knee limiter. Block-rate smoothing keeps changes
/// click-free; no locks on the audio thread.
public final class RealtimeDSP {

    private let sampleRate: Double

    // Targets (from UI) and their smoothed running values.
    private var tgtBassGain = 6.0, curBassGain = 6.0
    private var tgtFreq = 90.0,    curFreq = 90.0
    private var tgtWidth = 0.4,    curWidth = 0.4
    private var tgtSpace = 0.3,    curSpace = 0.3
    private var tgtRoom = 1.0,     curRoom = 1.0
    private var tgtTrimDB = 0.0,   curTrimDB = 0.0
    public var bypass = false

    public static let maxBassGainDB = 18.0

    // Per-channel bass biquad history.
    private var lx1 = 0.0, lx2 = 0.0, ly1 = 0.0, ly2 = 0.0
    private var rx1 = 0.0, rx2 = 0.0, ry1 = 0.0, ry2 = 0.0

    // Harmonic-bass one-pole low-pass state.
    private var bLpL = 0.0, bLpR = 0.0
    private let bLpCoeff: Double            // ~120 Hz

    // Space cross-feed delay (stereo) with feedback for a room tail.
    private let delayCap = 4096
    private let dL: UnsafeMutablePointer<Double>
    private let dR: UnsafeMutablePointer<Double>
    private var dWrite = 0

    // Cached per-block values.
    private var c: (b0: Double, b1: Double, b2: Double, a1: Double, a2: Double) = (1, 0, 0, 0, 0)
    private var sideGain = 0.8, trim = 1.0, bassDrive = 1.0, spaceAmt = 0.0
    private var autoGain = 1.0, delayLen = 1440, feedback = 0.0

    // MARK: Sleep mode
    public var nightMode = false
    public var nightCeiling = 0.35
    private var grEnv = 1.0
    public var masterGainTarget = 1.0
    private var masterGain = 1.0
    private let fadeStep: Double

    public init(sampleRate: Double = 48_000) {
        self.sampleRate = sampleRate
        self.fadeStep = 1.0 / (3.0 * sampleRate)
        self.bLpCoeff = 1.0 - exp(-2.0 * Double.pi * 120.0 / sampleRate)
        dL = .allocate(capacity: delayCap); dL.initialize(repeating: 0, count: delayCap)
        dR = .allocate(capacity: delayCap); dR.initialize(repeating: 0, count: delayCap)
    }

    deinit { dL.deallocate(); dR.deallocate() }

    /// Update targets from the current effect parameters.
    public func apply(_ p: EffectParams) {
        tgtBassGain = min(max(p.bassGainDB, 0), Self.maxBassGainDB)
        tgtFreq = min(max(p.bassFreqHz, 40), 200)
        tgtWidth = min(max(p.surroundWidth, 0), 1)
        tgtSpace = min(max(p.spaceMix, 0), 1)
        tgtTrimDB = min(max(p.outputTrimDB, -6), 6)
        switch p.spaceRoom {
        case .small: tgtRoom = 0.5
        case .medium: tgtRoom = 1.0
        case .large: tgtRoom = 1.7
        }
    }

    public func process(left: UnsafeMutablePointer<Float>,
                        right: UnsafeMutablePointer<Float>?,
                        frames: Int) {
        updateBlock()
        if bypass { return }
        for i in 0..<frames {
            let (l, r) = tick(Double(left[i]), Double(right?[i] ?? left[i]))
            left[i] = Float(l)
            if right != nil { right![i] = Float(r) }
        }
    }

    /// Interleaved stereo in place: `p[2i]` = L, `p[2i+1]` = R.
    public func processInterleavedStereo(_ p: UnsafeMutablePointer<Float>, frames: Int) {
        updateBlock()
        if bypass { return }
        for i in 0..<frames {
            let (l, r) = tick(Double(p[2 * i]), Double(p[2 * i + 1]))
            p[2 * i] = Float(l)
            p[2 * i + 1] = Float(r)
        }
    }

    // MARK: - Per-block / per-sample

    private func updateBlock() {
        let g = 0.15
        curBassGain += (tgtBassGain - curBassGain) * g
        curFreq     += (tgtFreq - curFreq) * g
        curWidth    += (tgtWidth - curWidth) * g
        curSpace    += (tgtSpace - curSpace) * g
        curRoom     += (tgtRoom - curRoom) * g
        curTrimDB   += (tgtTrimDB - curTrimDB) * g

        c = Self.lowShelfCoeffs(freq: curFreq, gainDB: curBassGain, sampleRate: sampleRate)
        sideGain = curWidth * 2.6
        trim = pow(10.0, curTrimDB / 20.0)
        bassDrive = 1.0 + (curBassGain / Self.maxBassGainDB) * 2.2     // gentler: 1...3.2
        spaceAmt = curSpace
        // Auto headroom: pull the level back as bass is boosted so peaks don't
        // slam the limiter (this is what removes the audible clipping).
        autoGain = pow(10.0, -(curBassGain * 0.55) / 20.0)
        delayLen = Swift.min(delayCap - 1, Int(820.0 * curRoom))       // room-scaled
        feedback = 0.28 * curRoom                                       // longer tail for halls
    }

    @inline(__always)
    private func tick(_ inL: Double, _ inR: Double) -> (Double, Double) {
        // 1. Bass low-shelf (Direct Form I), per channel.
        let lo = c.b0 * inL + c.b1 * lx1 + c.b2 * lx2 - c.a1 * ly1 - c.a2 * ly2
        lx2 = lx1; lx1 = inL; ly2 = ly1; ly1 = lo
        let ro = c.b0 * inR + c.b1 * rx1 + c.b2 * rx2 - c.a1 * ry1 - c.a2 * ry2
        rx2 = rx1; rx1 = inR; ry2 = ry1; ry1 = ro

        // 2. Harmonic bass: a touch of saturated low band for punch.
        bLpL += (lo - bLpL) * bLpCoeff
        bLpR += (ro - bLpR) * bLpCoeff
        let harmAmt = (bassDrive - 1.0) * 0.18
        var l = lo + tanh(bLpL * bassDrive) * harmAmt
        var r = ro + tanh(bLpR * bassDrive) * harmAmt

        // 3. Stereo width (mid/side).
        let mid = (l + r) * 0.5
        let side = (l - r) * 0.5 * sideGain
        l = mid + side
        r = mid - side

        // 4. Space: cross-feed feedback delay (room tail scales with size).
        if spaceAmt > 0.001 {
            let rIdx = (dWrite - delayLen + delayCap) % delayCap
            let wetL = dR[rIdx], wetR = dL[rIdx]
            l += wetL * spaceAmt * 0.4
            r += wetR * spaceAmt * 0.4
            dL[dWrite] = l + wetL * feedback * spaceAmt
            dR[dWrite] = r + wetR * feedback * spaceAmt
        } else {
            dL[dWrite] = l; dR[dWrite] = r
        }
        dWrite = (dWrite + 1) % delayCap

        // 5. Loudness guard.
        if nightMode {
            let level = Swift.max(abs(l), abs(r))
            let desired = level > nightCeiling ? nightCeiling / level : 1.0
            grEnv += (desired - grEnv) * (desired < grEnv ? 0.3 : 0.0005)
        } else {
            grEnv += (1.0 - grEnv) * 0.0005
        }

        // 6. Sleep fade.
        if masterGain > masterGainTarget {
            masterGain = Swift.max(masterGainTarget, masterGain - fadeStep)
        } else if masterGain < masterGainTarget {
            masterGain = Swift.min(masterGainTarget, masterGain + fadeStep * 4)
        }

        // 7. Auto-headroom + trim, then a transparent soft-knee limiter.
        let gain = grEnv * masterGain * trim * autoGain
        return (Self.softLimit(l * gain), Self.softLimit(r * gain))
    }

    /// RBJ low-shelf coefficients, normalized by a0. With `gainDB == 0` this is
    /// a pass-through (b == a).
    public static func lowShelfCoeffs(freq: Double, gainDB: Double, sampleRate: Double)
        -> (b0: Double, b1: Double, b2: Double, a1: Double, a2: Double) {
        let A = pow(10.0, gainDB / 40.0)
        let w0 = 2.0 * Double.pi * freq / sampleRate
        let cosw = cos(w0)
        let alpha = sin(w0) / 2.0 * sqrt(2.0)
        let twoSqrtAAlpha = 2.0 * sqrt(A) * alpha

        let b0 =      A * ((A + 1) - (A - 1) * cosw + twoSqrtAAlpha)
        let b1 =  2 * A * ((A - 1) - (A + 1) * cosw)
        let b2 =      A * ((A + 1) - (A - 1) * cosw - twoSqrtAAlpha)
        let a0 =          (A + 1) + (A - 1) * cosw + twoSqrtAAlpha
        let a1 =     -2 * ((A - 1) + (A + 1) * cosw)
        let a2 =          (A + 1) + (A - 1) * cosw - twoSqrtAAlpha

        return (b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0)
    }

    /// Soft-knee limiter: perfectly transparent below the threshold, smoothly
    /// compressed above it — so normal-level audio stays clean and only peaks
    /// are tamed (no global tanh distortion).
    @inline(__always)
    static func softLimit(_ x: Double) -> Double {
        let t = 0.75
        let a = abs(x)
        if a <= t { return x }
        let comp = t + (1 - t) * tanh((a - t) / (1 - t))
        return x < 0 ? -comp : comp
    }
}
