import Cocoa
import Carbon

typealias JSON = [String: Any]
let home = NSHomeDirectory()
let rex = ProcessInfo.processInfo.environment["router_rex"] ?? ""
let macism = ProcessInfo.processInfo.environment["router_macism"] ?? ""
let useWindowTitle = CGPreflightScreenCaptureAccess()
let preferences = UserDefaults(suiteName:"com.superlogical.rex")
let workspace = NSWorkspace.shared
let frontID = "com.superlogical.rex"
let debug = CommandLine.arguments.contains("--debug")
func note(_ message: String) {
    if debug { print(message); fflush(stdout) }
}

func process(_ path: String, _ args: [String]) -> Process {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: path)
    p.arguments = args
    p.standardInput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    p.environment = ProcessInfo.processInfo.environment.filter { !$0.key.hasPrefix("REX_") }
    return p
}

func json(_ data: Data) -> JSON? {
    (try? JSONSerialization.jsonObject(with: data)) as? JSON
}

func readRex(_ args: [String]) -> JSON? {
    let p = process(rex, ["--autostart=false", "--timeout", "4s"] + args)
    let pipe = Pipe()
    p.standardOutput = pipe
    do { try p.run() } catch { return nil }
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return p.terminationStatus == 0 ? json(data) : nil
}

func source() -> String? {
    guard let value = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(),
          let ptr = TISGetInputSourceProperty(value, kTISPropertyInputSourceID) else { return nil }
    return Unmanaged<CFString>.fromOpaque(ptr).takeUnretainedValue() as String
}

func rexTitle() -> String? {
    guard let app = workspace.frontmostApplication, app.bundleIdentifier == frontID,
          let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],0) as? [JSON] else { return nil }
    for w in windows where (w[kCGWindowOwnerPID as String] as? Int32) == app.processIdentifier &&
                            w[kCGWindowLayer as String] as? Int == 0 {
        guard let title = w[kCGWindowName as String] as? String, !title.isEmpty else { continue }
        return title
    }
    return nil
}

// Only take local input into account when another device shares the session.
func recentlyActive() -> Bool {
    let kinds: [CGEventType] = [.keyDown, .leftMouseDown, .leftMouseUp, .otherMouseDown]
    return kinds.contains { CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: $0) < 1.2 }
}

var router = Router()
var panes: [String:Pane] = [:]
var switching = false
var watchers: [Process] = []
var pending: DispatchWorkItem?
var running = true

var sampling: DispatchWorkItem?
var verify: DispatchWorkItem?
var lastVisible = Date.distantPast
var observed: String?
func displayed() -> String? {
    // Without window metadata, use Rex's saved current session ID. This can
    // lag behind a click, so never guess a session when the key is missing.
    if !useWindowTitle {
        guard workspace.frontmostApplication?.bundleIdentifier == frontID,
              let data = preferences?.data(forKey:"Workspace.lastFocusedSession"),
              let session = json(data)?["sessionID"] as? String,
              let pane = panes[session], !pane.shared || recentlyActive() || router.active == pane.id else { return nil }
        return pane.id
    }
    guard let window = rexTitle() else { return nil }
    return router.candidate(window: window, panes: Array(panes.values), localInput: recentlyActive())
}

func apply(_ target: String, to block: String) {
    guard !switching, displayed() == block, source() != target else { return }
    if macism.isEmpty {
        let attributes = [kTISPropertyInputSourceID as String: target] as CFDictionary
        if let items = TISCreateInputSourceList(attributes, false)?.takeRetainedValue() as? [TISInputSource],
           let item = items.first { TISSelectInputSource(item) }
        return
    }
    switching = true
    let p = process(macism, [target])
    p.standardOutput = FileHandle.nullDevice
    p.terminationHandler = { _ in
        DispatchQueue.main.async {
            switching = false
            note("result \(source() ?? "unknown")")
            reconcile()
        }
    }
    do { try p.run() } catch { switching = false }
}

func reconcile() {
    guard !switching else { return }
    guard let block = displayed() else {
        if Date().timeIntervalSince(lastVisible) > 0.5 {
            router.leave()
            sampling?.cancel()
            verify?.cancel()
        }
        return
    }
    lastVisible = Date()
    guard let original = source() else { return }
    if router.active == block {
        if original != observed { inputChanged() }
        return
    }
    sampling?.cancel()
    verify?.cancel()
    let target = router.enter(block,current:original)
    observed = target
    note("focus \(block.suffix(6)) \(original) -> \(target)")
    apply(target,to:block)
    // macOS may apply its own per-document selection after the Rex event.
    let check = DispatchWorkItem {
        if router.active == block && router.sources[block] == target { apply(target,to:block) }
    }
    verify = check
    DispatchQueue.main.asyncAfter(deadline:.now()+0.12,execute:check)
}

func inputChanged() {
    guard !switching, let block = router.active, displayed() == block,
          let value = source(), value != observed else { return }
    observed = value
    sampling?.cancel()
    let sample = DispatchWorkItem {
        guard !switching, router.active == block, observed == value else { return }
        router.remember(block,source:value)
        observed = value
        note("remember \(block.suffix(6)) \(value)")
    }
    sampling = sample
    DispatchQueue.main.asyncAfter(deadline:.now()+0.085,execute:sample)
}

func changed() {
    pending?.cancel()
    let item = DispatchWorkItem { reconcile() }
    pending = item
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.055, execute: item)
}

func clear(_ session: String) {
    router.close(session)
    panes.removeValue(forKey: session)
}

// No shell interpolation. Session IDs and block IDs come from the same Rex server.
final class Host {
    let prefix: [String]
    let queue: DispatchQueue
    var sessions = Set<String>()
    var generation = 0
    var updates: [String:DispatchWorkItem] = [:]
    init(_ endpoint: String) {
        prefix = endpoint.isEmpty ? [] : ["-S",endpoint]
        queue = DispatchQueue(label: "rex.ime." + endpoint, qos: .userInitiated)
    }

    func refresh(_ id: String, initial: Bool = false) {
        guard let view = readRex(prefix + ["session","inspect",id,"--json"]),
              let label = view["label"] as? String, let windows = view["windows"] as? [JSON] else { return }
        sessions.insert(id)
        let all = windows.flatMap { $0["layers"] as? [JSON] ?? [] }.flatMap { $0["blocks"] as? [JSON] ?? [] }
        let ids = Set(all.compactMap { $0["block_id"] as? String })
        let active = windows.first { ($0["window_id"] as? String) == (view["active_window_id"] as? String) }
        let focus = active?["focused_block_id"] as? String
        let clients = (view["clients"] as? [JSON] ?? []).compactMap { $0["info"] as? JSON }
        let apps = clients.filter { $0["kind"] as? String == "app" }
        let shared = apps.count > 1 || apps.contains { $0["platform"] as? String != "macos" }
        var current: Pane?
        if let focus, ids.contains(focus) {
            current = Pane(id: focus, session: id, label: label, shared: shared)
        }
        let value = current
        DispatchQueue.main.async {
            router.observe(session: id, blocks: ids, initial: initial)
            note("layout \(id.suffix(6)) \(ids.count) \(initial)")
            if let value, let old = panes[id], old.id == value.id {
                var updated = value
                updated.process = old.process
                updated.title = old.title
                panes[id] = updated
            } else { panes[id] = value }
            changed()
        }
        if let focus, !prefix.isEmpty { details(id,focus) }
    }

    func details(_ id: String, _ block: String) {
        let args = prefix + ["block","call","-s",id,"-b",block]
        let fg = readRex(args + ["process"])?["foreground"] as? JSON
        let app = fg?["name"] as? String ?? ""
        let title = readRex(args + ["title"])?["title"] as? String ?? ""
        DispatchQueue.main.async {
            guard panes[id]?.id == block else { return }
            panes[id]?.process = app
            panes[id]?.title = title
            changed()
        }
    }

    func update(_ id: String) {
        guard updates[id] == nil else { return }
        let work = DispatchWorkItem {
            self.updates[id] = nil
            self.refresh(id)
        }
        updates[id] = work
        queue.asyncAfter(deadline: .now() + 0.015, execute: work)
    }

    func event(_ record: JSON) {
        guard let payload = record["payload"] as? JSON,
              let id = (payload["session_id"] as? String) ?? ((payload["session"] as? JSON)?["session_id"] as? String) else { return }
        let e = (payload["event"] as? JSON) ?? record
        let data = e["payload"] as? JSON
        switch e["type"] as? String {
        case "session_destroyed", "session_removed":
            updates.removeValue(forKey:id)?.cancel()
            sessions.remove(id)
            DispatchQueue.main.async { clear(id) }
        case "session_view_changed", "session_created", "session_label_changed", "active_window_changed":
            update(id)
        case "block_event":
            guard !prefix.isEmpty, let block = data?["block_id"] as? String, let body = data?["payload"] as? JSON else { return }
            let fg = (body["foreground"] as? JSON)?["name"] as? String
            let title = body["title"] as? String
            guard fg != nil || title != nil else { return }
            DispatchQueue.main.async {
                guard panes[id]?.id == block else { return }
                if let fg { panes[id]?.process = fg }
                if let title { panes[id]?.title = title }
            }
        default: break
        }
    }

    func start() {
        let p = process(rex, ["--autostart=false","--timeout","5s"] + prefix + ["events","--all","--json"])
        let pipe = Pipe()
        p.standardOutput = pipe
        do { try p.run() } catch { return }
        watchers.append(p)
        let first = generation == 0
        generation += 1
        queue.async {
            guard let list = readRex(self.prefix + ["ls","--json"])?["sessions"] as? [JSON] else { return }
            let ids = Set(list.compactMap { $0["session_id"] as? String })
            for stale in self.sessions.subtracting(ids) { DispatchQueue.main.async { clear(stale) } }
            self.sessions = ids
            for id in ids { self.refresh(id,initial:first) }
        }
        DispatchQueue.global(qos: .utility).async {
            var buffer = Data()
            while true {
                let bytes = pipe.fileHandleForReading.availableData
                if bytes.isEmpty { break }
                buffer.append(bytes)
                while let end = buffer.firstIndex(of: 10) {
                    if let record = json(buffer.prefix(upTo:end)) {
                        self.queue.async { self.event(record) }
                    }
                    buffer.removeSubrange(...end)
                }
            }
            p.waitUntilExit()
            DispatchQueue.main.async {
                watchers.removeAll { $0 === p }
                guard running else { return }
                self.queue.async {
                    for id in self.sessions { DispatchQueue.main.async { panes[id] = nil } }
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + (self.prefix.isEmpty ? 2 : 30)) { self.start() }
            }
        }
    }
}

guard FileManager.default.isExecutableFile(atPath: rex) else { exit(1) }
func remotes() -> [String] {
    endpoints(readRex(["hosts","list","--json"])?["hosts"] as? [JSON] ?? [])
}
if CommandLine.arguments.contains("--test") || CommandLine.arguments.contains("--check") {
    print("Rex CLI: \(rex)")
    print("IME: \(macism.isEmpty ? "macOS TIS" : macism)")
    print("Focus: \(useWindowTitle ? "window title" : "Rex session preference")")
    print("Remote endpoints: \(remotes().count)")
    exit(0)
}
let lock = open(home + "/Library/Caches/rex-input-source-router.lock", O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
guard lock >= 0, flock(lock, LOCK_EX | LOCK_NB) == 0 else { exit(0) }

ftruncate(lock, 0)
FileHandle(fileDescriptor:lock,closeOnDealloc:false).write(Data("\(getpid())\n".utf8))
Host("").start()
DispatchQueue.global(qos:.utility).async {
    let addresses = remotes()
    DispatchQueue.main.async { for endpoint in addresses { Host(endpoint).start() } }
}
let signals = [SIGTERM,SIGINT].map { s -> DispatchSourceSignal in
    signal(s,SIG_IGN)
    let handler = DispatchSource.makeSignalSource(signal:s,queue:.main)
    handler.setEventHandler {
        running = false
        for w in watchers where w.isRunning { w.terminate() }
        exit(0)
    }
    handler.resume()
    return handler
}
let inputSourceObserver = DistributedNotificationCenter.default().addObserver(forName: Notification.Name(kTISNotifySelectedKeyboardInputSourceChanged as String), object:nil,queue:.main) { _ in inputChanged() }
// A session can become visible without any change in server layout.
Timer.scheduledTimer(withTimeInterval: 0.15, repeats: true) { _ in
    reconcile()
}
RunLoop.main.run()

