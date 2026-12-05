import Foundation
import SwiftUI

// The system design whiteboard's state: what's drawn, the tool in hand, the selection and the part of
// the board on screen. The candidate draws boxes, arrows and notes; the interviewer draws through
// apply(_:). Same rules as the desktop board (src/renderer/board.ts).

enum BoardTool: String, CaseIterable { case select, box, arrow, note }

@MainActor
final class BoardModel: ObservableObject {
    enum Selection: Equatable { case node(String), edge(String) }

    @Published private(set) var board = Board()
    @Published var tool: BoardTool = .select
    @Published var selection: Selection?
    @Published private(set) var pulsing: Set<String> = []
    /// The board coordinates at the top-left of the view.
    @Published var origin = CGPoint.zero
    /// An arrow being dragged out of a box.
    @Published var ghost: (from: CGPoint, to: CGPoint)?

    /// The view's size in points (one board unit is one point).
    var viewSize = CGSize(width: 800, height: 600)

    /// After every change the candidate or interviewer makes.
    var onChange: ((Board) -> Void)?
    /// Whenever the candidate is drawing or writing, even before a change is committed.
    var onActivity: (() -> Void)?

    private var pulseTask: Task<Void, Never>?

    func load(_ next: Board?) {
        board = next ?? Board()
        selection = nil
        pulseTask?.cancel()
        pulsing = []
        origin = .zero
        tool = .select
    }

    private func changed() {
        onChange?(board)
    }

    func node(_ id: String) -> BoardNode? { board.nodes.first { $0.id == id } }
    func edge(_ id: String) -> BoardEdge? { board.edges.first { $0.id == id } }

    // The interviewer may refer to things by id or by their label.
    private func resolve(_ ref: String) -> BoardNode? {
        node(ref) ?? board.nodes.first { $0.label.trimmingCharacters(in: .whitespaces).lowercased() == ref.trimmingCharacters(in: .whitespaces).lowercased() }
    }

    private func nextId(_ prefix: String) -> String {
        let used = Set(board.nodes.map(\.id) + board.edges.map(\.id))
        var i = 1
        while used.contains("\(prefix)\(i)") { i += 1 }
        return "\(prefix)\(i)"
    }

    @discardableResult
    private func addNode(_ kind: NodeKind, _ x: Double, _ y: Double, _ label: String, _ by: Author, id: String? = nil) -> BoardNode {
        // Notes get their own ids, so they never take an id the interviewer means for one of its boxes.
        let prefix = kind == .note ? "note" : by == .interviewer ? "i" : "n"
        let free = id.map { node($0) == nil && edge($0) == nil } ?? false
        let created = BoardNode(id: free ? id! : nextId(prefix), kind: kind, x: x.rounded(), y: y.rounded(), label: label, by: by)
        board.nodes.append(created)
        return created
    }

    @discardableResult
    private func addEdge(_ from: String, _ to: String, _ label: String, _ by: Author) -> BoardEdge? {
        if from == to || board.edges.contains(where: { $0.from == from && $0.to == to }) { return nil }
        let created = BoardEdge(id: nextId("e"), from: from, to: to, label: label, by: by)
        board.edges.append(created)
        return created
    }

    // MARK: The candidate draws

    /// Places a box or note centered on `point`, ready to be named.
    func place(_ kind: NodeKind, at point: CGPoint) -> String {
        let created = addNode(kind, point.x - BoardMetrics.width(kind) / 2, point.y - 26, "", .candidate)
        selection = .node(created.id)
        tool = .select
        onActivity?()
        return created.id
    }

    func connect(_ from: String, _ to: String) -> String? {
        guard let created = addEdge(from, to, "", .candidate) else { return nil }
        selection = .edge(created.id)
        tool = .select
        onActivity?()
        changed()
        return created.id
    }

    func move(_ id: String, to point: CGPoint) {
        guard let i = board.nodes.firstIndex(where: { $0.id == id }) else { return }
        board.nodes[i].x = point.x.rounded()
        board.nodes[i].y = point.y.rounded()
        onActivity?()
    }

    func finishMove() { changed() }

    func setLabel(_ selection: Selection, _ value: String, fresh: Bool) {
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        switch selection {
        case .node(let id):
            if fresh && text.isEmpty {
                // A new box abandoned without a name isn't kept.
                board.nodes.removeAll { $0.id == id }
                self.selection = nil
            } else if let i = board.nodes.firstIndex(where: { $0.id == id }) {
                board.nodes[i].label = text
            }
        case .edge(let id):
            if let i = board.edges.firstIndex(where: { $0.id == id }) { board.edges[i].label = text }
        }
        changed()
    }

    func deleteSelected() {
        guard let selection else { return }
        switch selection {
        case .node(let id):
            board.nodes.removeAll { $0.id == id }
            board.edges.removeAll { $0.from == id || $0.to == id }
        case .edge(let id):
            board.edges.removeAll { $0.id == id }
        }
        self.selection = nil
        onActivity?()
        changed()
    }

    // MARK: Hit testing (board coordinates)

    func nodeAt(_ p: CGPoint) -> String? {
        board.nodes.last { n in
            let s = BoardMetrics.size(n)
            return p.x >= n.x && p.x <= n.x + s.w && p.y >= n.y && p.y <= n.y + s.h
        }?.id
    }

    func edgeAt(_ p: CGPoint) -> String? {
        for e in board.edges.reversed() {
            guard let from = node(e.from), let to = node(e.to) else { continue }
            let a = BoardMetrics.edgePoint(from, toward: BoardMetrics.center(to))
            let b = BoardMetrics.edgePoint(to, toward: BoardMetrics.center(from))
            if distance(p, a, b) < 14 { return e.id }
        }
        return nil
    }

    private func distance(_ p: CGPoint, _ a: CGPoint, _ b: CGPoint) -> Double {
        let dx = b.x - a.x, dy = b.y - a.y
        let length = dx * dx + dy * dy
        let t = length == 0 ? 0 : max(0, min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length))
        return hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
    }

    // MARK: The interviewer draws

    // A free spot for a new box, trying `near` first, then around the middle of the view. Kept on
    // screen, where the candidate can read it.
    private func freeSpot(_ kind: NodeKind, near: BoardNode? = nil, from: CGPoint? = nil) -> CGPoint {
        let spot = findSpot(kind, near: near, from: from)
        let width = BoardMetrics.width(kind)
        return CGPoint(
            x: max(origin.x + 16, min(spot.x, origin.x + viewSize.width - width - 16)),
            y: max(origin.y + 60, min(spot.y, origin.y + viewSize.height - 90))
        )
    }

    private func findSpot(_ kind: NodeKind, near: BoardNode?, from: CGPoint?) -> CGPoint {
        let width = BoardMetrics.width(kind)
        func overlaps(_ x: Double, _ y: Double) -> Bool {
            board.nodes.contains { n in
                let s = BoardMetrics.size(n)
                return x < n.x + s.w + 24 && x + width + 24 > n.x && y < n.y + s.h + 24 && y + 80 + 24 > n.y
            }
        }
        let start = near.map { CGPoint(x: $0.x, y: $0.y) }
            ?? from
            ?? CGPoint(x: origin.x + viewSize.width / 2 - width / 2, y: origin.y + viewSize.height / 2 - 30)
        let steps: [(Double, Double)] = near != nil
            ? [(220, 0), (0, 120), (-220, 0), (0, -120), (220, 120), (-220, 120), (220, -120), (-220, -120)]
            : [(0, 0)]
        for ring in 1...6 {
            for (dx, dy) in steps {
                let x = start.x + dx * Double(ring), y = start.y + dy * Double(ring)
                if !overlaps(x, y) { return CGPoint(x: x, y: y) }
            }
        }
        // Spiral out from the start when the obvious spots are taken.
        for r in 1..<40 {
            for a in 0..<8 {
                let angle = Double(a) / 8 * .pi * 2
                let x = start.x + cos(angle) * Double(r) * 60, y = start.y + sin(angle) * Double(r) * 40
                if !overlaps(x, y) { return CGPoint(x: x, y: y) }
            }
        }
        return start
    }

    func apply(_ ops: BoardOps) {
        // An id the interviewer asked for may already be taken; within this drawing it still means the new box.
        var alias: [String: String] = [:]
        func find(_ ref: String?) -> BoardNode? {
            guard let ref else { return nil }
            return alias[ref].flatMap { node($0) } ?? resolve(ref)
        }
        for add in ops.add {
            let label = add.label.trimmingCharacters(in: .whitespacesAndNewlines)
            if label.isEmpty { continue }
            let spot = freeSpot(.box, near: find(add.near))
            let created = addNode(.box, spot.x, spot.y, label, .interviewer, id: add.id)
            if let id = add.id { alias[id] = created.id }
        }
        if let note = ops.note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty {
            // Interviewer notes stack down the right of the visible board.
            let spot = freeSpot(.note, from: CGPoint(x: origin.x + viewSize.width - BoardMetrics.width(.note) - 24, y: origin.y + 64))
            addNode(.note, spot.x, spot.y, note, .interviewer)
        }
        for link in ops.connect {
            if let from = find(link.from), let to = find(link.to) {
                addEdge(from.id, to.id, link.label.trimmingCharacters(in: .whitespacesAndNewlines), .interviewer)
            }
        }
        let highlight = ops.highlight.compactMap { find($0)?.id }
        if !highlight.isEmpty {
            pulsing = Set(highlight)
            // A newer highlight restarts the timer rather than being cut short by the older one.
            pulseTask?.cancel()
            pulseTask = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 4_500_000_000)
                guard !Task.isCancelled else { return }
                self?.pulsing = []
            }
        }
        changed()
    }
}
