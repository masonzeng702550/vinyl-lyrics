import Foundation
import Network

// 黑膠音效引擎（Vinyl Sound）
//
// 沒有視窗、在背景執行的小程式。把整台電腦的聲音接進來，加上低音、空間感、
// 立體寬度和限幅器後再送到耳機或喇叭。Spotify 裡的黑膠歌詞面板透過
// http://127.0.0.1:47824 控制它（只聽本機，且只接受 Spotify 的要求）。
//
//   GET /health                             -> {"ok":true}
//   GET /state                              -> 目前狀態
//   GET /params?bass=&freq=&space=&width=&trim=   調整（可只給一部分）
//   GET /routing?on=1|0                     開／關全系統音效
//
// 上次的設定（含開關）會存起來，開機後自動恢復。

// MARK: - Engine

final class SoundEngine {
    let dsp = RealtimeDSP()
    private lazy var router: SystemAudioRouter = SystemAudio.makeRouter(dsp: dsp)
    private(set) var params = EffectParams.flat
    private(set) var lastError: String?

    private let statePath: String = {
        let dir = (NSHomeDirectory() as NSString).appendingPathComponent("Library/Application Support/VinylLyrics")
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        return (dir as NSString).appendingPathComponent("sound.json")
    }()

    var routing: Bool { router.isActive }

    init() {
        dsp.apply(params)
    }

    func restore() {
        guard let data = FileManager.default.contents(atPath: statePath),
              let saved = try? JSONDecoder().decode(Saved.self, from: data) else { return }
        params = saved.params
        dsp.apply(params)
        if saved.routing { setRouting(true) }
    }

    func update(_ p: EffectParams) {
        params = p
        dsp.apply(p)
        save()
    }

    func setRouting(_ on: Bool) {
        if on && !router.isActive {
            do {
                try router.start()
                lastError = nil
            } catch {
                lastError = String(describing: error)
                NSLog("[VinylSound] start failed: \(error)")
            }
        } else if !on && router.isActive {
            router.stop()
        }
        save()
    }

    func shutdown() {
        if router.isActive { router.stop() }
    }

    private struct Saved: Codable {
        var params: EffectParams
        var routing: Bool
    }

    private func save() {
        let s = Saved(params: params, routing: router.isActive)
        if let d = try? JSONEncoder().encode(s) {
            try? d.write(to: URL(fileURLWithPath: statePath), options: .atomic)
        }
    }
}

// MARK: - Local control server

final class ControlServer: @unchecked Sendable {
    static let port: UInt16 = 47824
    private static let allowedOrigins: Set<String> = ["https://xpui.app.spotify.com"]

    private let engine: SoundEngine
    private let queue: DispatchQueue
    private var listener: NWListener?

    init(engine: SoundEngine, queue: DispatchQueue) {
        self.engine = engine
        self.queue = queue
    }

    func start() throws {
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: Self.port)!)
        params.allowLocalEndpointReuse = true
        let l = try NWListener(using: params)
        l.newConnectionHandler = { [weak self] conn in self?.handle(conn) }
        l.stateUpdateHandler = { state in
            if case .failed(let err) = state {
                NSLog("[VinylSound] listener failed: \(err)")
                exit(1)   // launchd 會重新啟動
            }
        }
        l.start(queue: queue)
        listener = l
    }

    private func handle(_ conn: NWConnection) {
        conn.start(queue: queue)
        conn.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, _, _ in
            guard let self = self, let data = data, let text = String(data: data, encoding: .utf8) else {
                conn.cancel(); return
            }
            let lines = text.components(separatedBy: "\r\n")
            let parts = (lines.first ?? "").split(separator: " ")
            guard parts.count >= 2 else { conn.cancel(); return }
            var origin: String?
            for line in lines.dropFirst() {
                let kv = line.split(separator: ":", maxSplits: 1)
                if kv.count == 2, kv[0].trimmingCharacters(in: .whitespaces).lowercased() == "origin" {
                    origin = kv[1].trimmingCharacters(in: .whitespaces)
                }
            }
            // 其他網站的網頁一律拒絕，避免被亂改聲音
            if let o = origin, !Self.allowedOrigins.contains(o) {
                return self.send(conn, "403 Forbidden", origin: nil, ["error": "origin not allowed"])
            }
            if parts[0] == "OPTIONS" { return self.send(conn, "204 No Content", origin: origin, nil) }
            guard parts[0] == "GET", let comps = URLComponents(string: "http://x" + parts[1]) else {
                return self.send(conn, "405 Method Not Allowed", origin: origin, ["error": "GET only"])
            }
            var q: [String: String] = [:]
            for item in comps.queryItems ?? [] { q[item.name] = item.value ?? "" }
            let (status, body) = self.route(comps.path, q)
            self.send(conn, status, origin: origin, body)
        }
    }

    private func route(_ path: String, _ q: [String: String]) -> (String, Any) {
        func num(_ k: String) -> Double? { q[k].flatMap(Double.init) }
        switch path {
        case "/health":
            return ("200 OK", ["ok": true, "name": "vinyl-sound", "version": 1])
        case "/state":
            break
        case "/params":
            var p = engine.params
            if let v = num("bass") { p.bassGainDB = min(max(v, 0), RealtimeDSP.maxBassGainDB) }
            if let v = num("freq") { p.bassFreqHz = min(max(v, 40), 200) }
            if let v = num("space") { p.spaceMix = min(max(v, 0), 1) }
            if let v = num("width") { p.surroundWidth = min(max(v, 0), 1) }
            if let v = num("trim") { p.outputTrimDB = min(max(v, -6), 6) }
            engine.update(p)
        case "/routing":
            if let v = q["on"] { engine.setRouting(v == "1" || v == "true") }
        default:
            return ("404 Not Found", ["error": "not found"])
        }
        let p = engine.params
        var body: [String: Any] = [
            "ok": true,
            "name": "vinyl-sound",
            "routing": engine.routing,
            "params": ["bass": p.bassGainDB, "freq": p.bassFreqHz, "space": p.spaceMix,
                       "width": p.surroundWidth, "trim": p.outputTrimDB,
                       "maxBass": RealtimeDSP.maxBassGainDB],
        ]
        if let e = engine.lastError { body["error"] = e }
        return ("200 OK", body)
    }

    private func send(_ conn: NWConnection, _ status: String, origin: String?, _ json: Any?) {
        var body = Data()
        if let json = json, let d = try? JSONSerialization.data(withJSONObject: json) { body = d }
        var head = "HTTP/1.1 \(status)\r\n"
        if let o = origin, Self.allowedOrigins.contains(o) {
            head += "Access-Control-Allow-Origin: \(o)\r\nVary: Origin\r\n"
        }
        head += "Access-Control-Allow-Private-Network: true\r\n"
        head += "Access-Control-Allow-Methods: GET, OPTIONS\r\nAccess-Control-Allow-Headers: *\r\n"
        head += "Content-Type: application/json; charset=utf-8\r\n"
        head += "Content-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        var out = Data(head.utf8)
        out.append(body)
        conn.send(content: out, completion: .contentProcessed { _ in conn.cancel() })
    }
}

// MARK: - Main

let queue = DispatchQueue(label: "com.vinyllyrics.sound")
let engine = SoundEngine()
let server = ControlServer(engine: engine, queue: queue)

// 結束時（登出、移除、launchctl stop）先把聲音還原
for sig in [SIGTERM, SIGINT, SIGHUP] {
    signal(sig, SIG_IGN)
    let src = DispatchSource.makeSignalSource(signal: sig, queue: queue)
    src.setEventHandler {
        engine.shutdown()
        exit(0)
    }
    src.resume()
    _ = Unmanaged.passRetained(src)
}

queue.async {
    do {
        try server.start()
        NSLog("[VinylSound] listening on 127.0.0.1:\(ControlServer.port)")
    } catch {
        NSLog("[VinylSound] cannot listen: \(error)")
        exit(1)
    }
    engine.restore()
}

dispatchMain()
