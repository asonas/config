import Foundation

struct Pane: Equatable {
    let id: String
    let session: String
    let label: String
    var process = ""
    var title = ""
    var shared = false
}

func resolve(_ window: String, _ panes: [Pane]) -> Pane? {
    let candidates = panes.filter { window.hasSuffix(" - " + $0.label) }
    guard let maxLength = candidates.map({ $0.label.count }).max() else { return nil }
    let longest = candidates.filter { $0.label.count == maxLength }
    if longest.count == 1 { return longest[0] }
    let prefix = String(window.dropLast(maxLength + 3))
    let matches = longest.filter { pane in
        let app = pane.process.lowercased().hasSuffix(".exe") ? String(pane.process.dropLast(4)) : pane.process
        return (!app.isEmpty && (prefix == app || prefix.hasPrefix(app + " "))) ||
            (!pane.title.isEmpty && (prefix == pane.title || pane.title.hasSuffix(" " + prefix)))
    }
    return matches.count == 1 ? matches[0] : nil
}

// Record the stable choice while the pane is active. At focus time AppKit
// may already have switched contexts, so never read the old pane's IME then.
struct Router {
    static let abc = "com.apple.keylayout.ABC"
    private(set) var pending = Set<String>()
    private var known: [String:Set<String>] = [:]
    private(set) var sources: [String:String] = [:]
    private(set) var active: String?

    mutating func observe(session: String, blocks: Set<String>, initial: Bool) {
        let previous = known[session] ?? []
        for id in previous.subtracting(blocks) {
            pending.remove(id)
            sources[id] = nil
            if active == id { active = nil }
        }
        if !initial { pending.formUnion(blocks.subtracting(previous)) }
        known[session] = blocks
    }

    mutating func close(_ session: String) {
        observe(session:session,blocks:[],initial:true)
        known.removeValue(forKey: session)
    }

    func candidate(window: String, panes: [Pane], localInput: Bool) -> String? {
        guard let pane = resolve(window, panes), !pane.shared || localInput || active == pane.id else { return nil }
        return pane.id
    }

    mutating func leave() { active = nil }

    mutating func enter(_ block: String, current: String) -> String {
        active = block
        let created = pending.remove(block) != nil
        let desired = sources[block] ?? (created ? Self.abc : current)
        sources[block] = desired
        return desired
    }

    mutating func remember(_ block: String, source: String) {
        if active == block { sources[block] = source }
    }
}

// Limit automatic connections to the user's two Rex CLI aliases. Do not
// implicitly attach to every saved server or trigger an SSH key prompt.
func endpoints(_ hosts: [[String:Any]]) -> [String] {
    var result: [String] = []
    for item in hosts {
        guard let host = item["host"] as? [String:Any],
              let label = host["label"] as? String,
              ["nas","komachi"].contains(label.lowercased()),
              let urls = host["endpoints"] as? [String] else { continue }
        if let endpoint = urls.first(where: {
            guard let u = URLComponents(string:$0), let name = u.host, !name.isEmpty,
                  u.user == nil, u.password == nil, u.query == nil, u.fragment == nil else { return false }
            return u.scheme == "https" || (u.scheme == "http" && (name.hasSuffix(".ts.net") || name == label))
        }), !result.contains(endpoint) { result.append(endpoint) }
    }
    return result
}
