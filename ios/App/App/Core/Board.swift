import Foundation

// The shared whiteboard of a system design interview: boxes, notes and arrows, drawn by the candidate
// or the interviewer.

enum Author: String, Codable { case candidate, interviewer }

enum NodeKind: String, Codable { case box, note }

struct BoardNode: Codable, Equatable, Identifiable {
    var id: String
    var kind: NodeKind
    var x: Double
    var y: Double
    var label: String
    var by: Author
}

struct BoardEdge: Codable, Equatable, Identifiable {
    var id: String
    var from: String
    var to: String
    var label: String
    var by: Author
}

struct Board: Codable, Equatable {
    var nodes: [BoardNode] = []
    var edges: [BoardEdge] = []

    init(nodes: [BoardNode] = [], edges: [BoardEdge] = []) {
        self.nodes = nodes
        self.edges = edges
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        nodes = (try? c.decodeIfPresent([BoardNode].self, forKey: .nodes)).flatMap { $0 } ?? []
        edges = (try? c.decodeIfPresent([BoardEdge].self, forKey: .edges)).flatMap { $0 } ?? []
    }

    var isEmpty: Bool { nodes.isEmpty && edges.isEmpty }
}

/// The board as text, for the interviewer to read. Ids let it refer to things when it draws.
func describeBoard(_ board: Board?) -> String {
    guard let board, !board.isEmpty else { return "Whiteboard: empty." }
    func name(_ id: String) -> String {
        if let node = board.nodes.first(where: { $0.id == id }) {
            return "[\(node.id)] \"\(node.label.isEmpty ? "untitled" : node.label)\""
        }
        return "[\(id)]"
    }
    func who(_ by: Author) -> String { by == .interviewer ? " (you drew this)" : "" }
    let boxes = board.nodes.filter { $0.kind == .box }
    let notes = board.nodes.filter { $0.kind == .note }
    var lines = ["Whiteboard now:"]
    if !boxes.isEmpty { lines.append("Boxes: " + boxes.map { "\(name($0.id))\(who($0.by))" }.joined(separator: "; ")) }
    if !board.edges.isEmpty {
        lines.append("Arrows: " + board.edges.map { e in
            "\(name(e.from)) → \(name(e.to))\(e.label.isEmpty ? "" : " labelled \"\(e.label)\"")\(who(e.by))"
        }.joined(separator: "; "))
    }
    if !notes.isEmpty { lines.append("Notes: " + notes.map { "\(name($0.id))\(who($0.by))" }.joined(separator: "; ")) }
    return lines.joined(separator: "\n")
}

// MARK: - Drawing by the interviewer

// What the interviewer writes inside <board>…</board> to draw. Every key is optional, and it comes from
// a model, so every field is checked before use.
struct BoardOps {
    struct Add { var id: String?; var label: String; var near: String? }
    struct Connect { var from: String; var to: String; var label: String }

    var note: String?
    var add: [Add] = []
    var connect: [Connect] = []
    var highlight: [String] = []

    /// nil unless the JSON is an object.
    init?(json: String) {
        guard let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        note = object["note"] as? String
        for item in object["add"] as? [Any] ?? [] {
            guard let item = item as? [String: Any], let label = item["label"] as? String else { continue }
            add.append(Add(id: item["id"] as? String, label: label, near: item["near"] as? String))
        }
        for item in object["connect"] as? [Any] ?? [] {
            guard let item = item as? [String: Any], let from = item["from"] as? String, let to = item["to"] as? String else { continue }
            connect.append(Connect(from: from, to: to, label: (item["label"] as? String) ?? ""))
        }
        highlight = (object["highlight"] as? [Any] ?? []).compactMap { $0 as? String }
    }
}

// MARK: - Layout shared by the board view and its model

enum BoardMetrics {
    static let line: Double = 18
    static let pad: Double = 12
    static func width(_ kind: NodeKind) -> Double { kind == .box ? 150 : 196 }
    static func chars(_ kind: NodeKind) -> Int { kind == .box ? 18 : 26 }

    /// Word-wraps a label into lines of at most `chars` characters.
    static func wrap(_ text: String, _ chars: Int) -> [String] {
        var lines: [String] = []
        for paragraph in text.components(separatedBy: "\n") {
            var line = ""
            for word in paragraph.split(whereSeparator: { $0.isWhitespace }).map(String.init) {
                if !line.isEmpty && (line + " " + word).count > chars {
                    lines.append(line)
                    line = ""
                }
                line = line.isEmpty ? word : "\(line) \(word)"
                while line.count > chars {
                    lines.append(String(line.prefix(chars)))
                    line = String(line.dropFirst(chars))
                }
            }
            lines.append(line)
        }
        return lines.isEmpty ? [""] : lines
    }

    static func size(_ node: BoardNode) -> (w: Double, h: Double, lines: [String]) {
        let lines = wrap(node.label, chars(node.kind))
        return (width(node.kind), max(52, pad * 2 + Double(lines.count) * line), lines)
    }

    static func centre(_ node: BoardNode) -> CGPoint {
        let s = size(node)
        return CGPoint(x: node.x + s.w / 2, y: node.y + s.h / 2)
    }

    /// Where the line from a box's centre towards `target` leaves the box.
    static func edgePoint(_ node: BoardNode, toward target: CGPoint) -> CGPoint {
        let s = size(node)
        let c = centre(node)
        let dx = target.x - c.x
        let dy = target.y - c.y
        if dx == 0 && dy == 0 { return c }
        let t = min(s.w / 2 / abs(dx == 0 ? 1e-9 : dx), s.h / 2 / abs(dy == 0 ? 1e-9 : dy))
        return CGPoint(x: c.x + dx * min(t, 1), y: c.y + dy * min(t, 1))
    }
}
