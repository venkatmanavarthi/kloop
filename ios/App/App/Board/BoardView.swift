import SwiftUI

// The whiteboard on screen. Tools: Select · Box · Arrow · Note. With Select, drag a box to move it and
// drag empty space to pan; double-tap a box or arrow to write on it, or empty space to add a box.
// Read-only, it frames the whole drawing (the feedback screen).

private enum Palette {
    static let bg = Color(hex: "#0f0f0f")
    static let dot = Color(hex: "#ffffff1c")
    static let boxFill = Color(hex: "#171717")
    static let boxStroke = Color(hex: "#ffffff59")
    static let noteFill = Color(hex: "#2a2614")
    static let noteStroke = Color(hex: "#ffd86b4d")
    static let noteText = Color(hex: "#f5e6b8")
    static let interviewerNoteFill = Color(hex: "#13202b")
    static let interviewerNoteText = Color(hex: "#cfe9ff")
    static let lineColor = Color(hex: "#ffffffa6")
    static let tag = Color(hex: "#1a1a1a")
}

struct BoardView: View {
    @ObservedObject var model: BoardModel
    var readOnly = false

    @State private var drag: DragMode?
    @State private var lastTap: (time: Date, point: CGPoint)?
    @State private var editing: (selection: BoardModel.Selection, fresh: Bool)?
    @State private var editText = ""

    private enum DragMode {
        case move(id: String, dx: Double, dy: Double, moved: Bool)
        case pan(start: CGPoint, origin: CGPoint)
        case arrow(from: String)
        case tap
    }

    var body: some View {
        GeometryReader { geometry in
            let transform = transform(for: geometry.size)
            ZStack(alignment: .topLeading) {
                Canvas { context, size in
                    draw(&context, size: size, transform: transform)
                }
                .contentShape(Rectangle())
                .gesture(readOnly ? nil : gesture(transform))

                if !readOnly {
                    toolbar.padding(10)
                    if model.board.nodes.isEmpty {
                        Text(emptyHint)
                            .font(.system(size: 14))
                            .foregroundColor(Theme.dim)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .allowsHitTesting(false)
                    }
                }
            }
            .onAppear { model.viewSize = geometry.size }
            .onChange(of: geometry.size) { model.viewSize = $0 }
        }
        .background(Palette.bg)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Color(hex: "#ffffff14")))
        .alert(editTitle, isPresented: Binding(get: { editing != nil }, set: { if !$0 { cancelEdit() } })) {
            TextField(editPlaceholder, text: $editText)
            Button("Cancel", role: .cancel) { cancelEdit() }
            Button("Done") { commitEdit() }
        }
    }

    private var emptyHint: String {
        switch model.tool {
        case .select: return "Sketch your design as you talk.\nPick Box, then tap to place one."
        case .box: return "Tap to place a box."
        case .arrow: return "Drag from one box to another."
        case .note: return "Tap to place a note."
        }
    }

    // MARK: Coordinates

    private struct Transform {
        var origin: CGPoint
        var scale: Double
        var offset: CGPoint
        func screen(_ p: CGPoint) -> CGPoint { CGPoint(x: (p.x - origin.x) * scale + offset.x, y: (p.y - origin.y) * scale + offset.y) }
        func board(_ p: CGPoint) -> CGPoint { CGPoint(x: (p.x - offset.x) / scale + origin.x, y: (p.y - offset.y) / scale + origin.y) }
    }

    private func transform(for size: CGSize) -> Transform {
        guard readOnly, !model.board.nodes.isEmpty else { return Transform(origin: model.origin, scale: 1, offset: .zero) }
        // Frame the whole drawing.
        let sizes = model.board.nodes.map { ($0, BoardMetrics.size($0)) }
        let minX = sizes.map { $0.0.x }.min()! - 30
        let minY = sizes.map { $0.0.y }.min()! - 30 - 14
        let maxX = sizes.map { $0.0.x + $0.1.w }.max()! + 30
        let maxY = sizes.map { $0.0.y + $0.1.h }.max()! + 30
        let scale = min(size.width / (maxX - minX), size.height / (maxY - minY), 1.4)
        let offset = CGPoint(x: (size.width - (maxX - minX) * scale) / 2, y: (size.height - (maxY - minY) * scale) / 2)
        return Transform(origin: CGPoint(x: minX, y: minY), scale: scale, offset: offset)
    }

    // MARK: Drawing

    private func draw(_ context: inout GraphicsContext, size: CGSize, transform t: Transform) {
        // Dot grid, fixed to the board so it moves when panning.
        let step = 24 * t.scale
        let start = t.screen(CGPoint(x: (t.board(.zero).x / 24).rounded(.down) * 24, y: (t.board(.zero).y / 24).rounded(.down) * 24))
        var dots = Path()
        var x = start.x
        while x < size.width {
            var y = start.y
            while y < size.height {
                dots.addEllipse(in: CGRect(x: x, y: y, width: 2, height: 2))
                y += step
            }
            x += step
        }
        context.fill(dots, with: .color(Palette.dot))

        context.scaleBy(x: 1, y: 1)
        let s = t.scale

        for edge in model.board.edges {
            guard let from = model.node(edge.from), let to = model.node(edge.to) else { continue }
            let a = t.screen(BoardMetrics.edgePoint(from, toward: BoardMetrics.centre(to)))
            let b = t.screen(BoardMetrics.edgePoint(to, toward: BoardMetrics.centre(from)))
            let selected = model.selection == .edge(edge.id)
            let color = selected ? Color.white : edge.by == .interviewer ? Theme.info : Palette.lineColor
            arrow(&context, from: a, to: b, color: color, width: (selected ? 2.5 : 1.5) * s, dashed: false)
            if !edge.label.isEmpty {
                let label = edge.label.count > 30 ? String(edge.label.prefix(29)) + "…" : edge.label
                let mid = CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2)
                let width = min(220, Double(label.count) * 7 + 14) * s
                let rect = CGRect(x: mid.x - width / 2, y: mid.y - 11 * s, width: width, height: 22 * s)
                context.fill(Path(roundedRect: rect, cornerRadius: 6 * s), with: .color(Palette.tag))
                context.stroke(Path(roundedRect: rect, cornerRadius: 6 * s), with: .color(Color(hex: "#ffffff29")), lineWidth: 1)
                context.draw(Text(label).font(.system(size: 12 * s)).foregroundColor(Theme.fg), at: mid)
            }
        }

        if let ghost = model.ghost {
            arrow(&context, from: t.screen(ghost.from), to: t.screen(ghost.to), color: Palette.lineColor, width: 1.5, dashed: true)
        }

        for node in model.board.nodes {
            let size = BoardMetrics.size(node)
            let origin = t.screen(CGPoint(x: node.x, y: node.y))
            let rect = CGRect(x: origin.x, y: origin.y, width: size.w * s, height: size.h * s)
            let shape = Path(roundedRect: rect, cornerRadius: (node.kind == .box ? 10 : 4) * s)
            let byInterviewer = node.by == .interviewer
            let selected = model.selection == .node(node.id)
            let pulsing = model.pulsing.contains(node.id)
            let fill = node.kind == .box ? Palette.boxFill : byInterviewer ? Palette.interviewerNoteFill : Palette.noteFill
            var stroke = node.kind == .box ? Palette.boxStroke : Palette.noteStroke
            if byInterviewer { stroke = Theme.info }
            if selected { stroke = .white }
            if pulsing {
                context.fill(Path(roundedRect: rect.insetBy(dx: -6 * s, dy: -6 * s), cornerRadius: 14 * s), with: .color(Theme.info.opacity(0.18)))
                stroke = Theme.info
            }
            context.fill(shape, with: .color(fill))
            context.stroke(shape, with: .color(stroke), lineWidth: (selected || pulsing ? 2 : 1.25) * s)

            let textColor = node.label.isEmpty ? Theme.dim
                : node.kind == .box ? Theme.fg
                : byInterviewer ? Palette.interviewerNoteText : Palette.noteText
            let lines = node.label.isEmpty ? [node.kind == .box ? "Double-tap to name" : "Double-tap to write"] : size.lines
            let top = origin.y + ((size.h - Double(lines.count) * BoardMetrics.line) / 2) * s
            for (i, line) in lines.enumerated() {
                let y = top + (Double(i) * BoardMetrics.line + BoardMetrics.line / 2) * s
                let text = Text(line).font(.system(size: (node.kind == .box ? 14 : 13.5) * s, weight: node.kind == .box ? .medium : .regular)).foregroundColor(textColor)
                if node.kind == .box {
                    context.draw(text, at: CGPoint(x: rect.midX, y: y), anchor: .center)
                } else {
                    context.draw(text, at: CGPoint(x: origin.x + BoardMetrics.pad * s, y: y), anchor: .leading)
                }
            }
            if byInterviewer {
                context.draw(Text("interviewer").font(.system(size: 10 * s, weight: .medium)).foregroundColor(Theme.info),
                             at: CGPoint(x: rect.maxX - 4 * s, y: rect.minY - 4 * s), anchor: .bottomTrailing)
            }
        }
    }

    private func arrow(_ context: inout GraphicsContext, from a: CGPoint, to b: CGPoint, color: Color, width: Double, dashed: Bool) {
        var line = Path()
        line.move(to: a)
        line.addLine(to: b)
        context.stroke(line, with: .color(color), style: StrokeStyle(lineWidth: width, lineCap: .round, dash: dashed ? [5, 5] : []))
        let angle = atan2(b.y - a.y, b.x - a.x)
        let head = 9 + width * 1.5
        var tip = Path()
        tip.move(to: b)
        tip.addLine(to: CGPoint(x: b.x - head * cos(angle - .pi / 7), y: b.y - head * sin(angle - .pi / 7)))
        tip.addLine(to: CGPoint(x: b.x - head * cos(angle + .pi / 7), y: b.y - head * sin(angle + .pi / 7)))
        tip.closeSubpath()
        context.fill(tip, with: .color(color))
    }

    // MARK: Touch

    private func gesture(_ t: Transform) -> some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { value in
                let start = t.board(value.startLocation)
                let p = t.board(value.location)
                let distance = hypot(value.translation.width, value.translation.height)
                if drag == nil {
                    let node = model.nodeAt(start)
                    switch model.tool {
                    case .arrow where node != nil:
                        drag = .arrow(from: node!)
                    case .select:
                        if let node, let n = model.node(node) {
                            model.selection = .node(node)
                            drag = .move(id: node, dx: start.x - n.x, dy: start.y - n.y, moved: false)
                        } else {
                            drag = .pan(start: value.startLocation, origin: model.origin)
                        }
                    default:
                        drag = .tap
                    }
                    model.onActivity?()
                }
                switch drag {
                case .move(let id, let dx, let dy, let moved):
                    guard moved || distance > 4 else { return }
                    drag = .move(id: id, dx: dx, dy: dy, moved: true)
                    model.move(id, to: CGPoint(x: p.x - dx, y: p.y - dy))
                case .pan(let startPoint, let origin):
                    model.origin = CGPoint(x: origin.x - (value.location.x - startPoint.x), y: origin.y - (value.location.y - startPoint.y))
                case .arrow(let from):
                    if let node = model.node(from) {
                        model.ghost = (BoardMetrics.edgePoint(node, toward: p), p)
                        model.onActivity?()
                    }
                default:
                    break
                }
            }
            .onEnded { value in
                let current = drag
                drag = nil
                model.ghost = nil
                let p = t.board(value.location)
                let isTap = hypot(value.translation.width, value.translation.height) < 6
                switch current {
                case .move(_, _, _, true):
                    model.finishMove()
                    return
                case .arrow(let from):
                    if let over = model.nodeAt(p), over != from, let created = model.connect(from, over) {
                        beginEdit(.edge(created), fresh: false, text: "")
                    }
                    return
                default:
                    break
                }
                guard isTap else { return }
                // Two taps in quick succession at the same spot: write on what's there, or add a box.
                if let last = lastTap, Date().timeIntervalSince(last.time) < 0.35, hypot(last.point.x - p.x, last.point.y - p.y) < 20 {
                    lastTap = nil
                    if let node = model.nodeAt(p) {
                        beginEdit(.node(node), fresh: false, text: model.node(node)?.label ?? "")
                    } else if let edge = model.edgeAt(p) {
                        beginEdit(.edge(edge), fresh: false, text: model.edge(edge)?.label ?? "")
                    } else {
                        if case .node(let id) = model.selection, model.node(id)?.label.isEmpty == true { return }
                        let id = model.place(.box, at: p)
                        beginEdit(.node(id), fresh: true, text: "")
                    }
                    return
                }
                lastTap = (Date(), p)
                switch model.tool {
                case .box, .note:
                    if model.nodeAt(p) == nil {
                        let id = model.place(model.tool == .box ? .box : .note, at: p)
                        lastTap = nil
                        beginEdit(.node(id), fresh: true, text: "")
                    }
                case .select:
                    if let node = model.nodeAt(p) { model.selection = .node(node) }
                    else if let edge = model.edgeAt(p) { model.selection = .edge(edge) }
                    else { model.selection = nil }
                case .arrow:
                    break
                }
            }
    }

    // MARK: Writing labels

    private var editTitle: String {
        guard let editing else { return "" }
        switch editing.selection {
        case .edge: return "Label the arrow"
        case .node(let id): return model.node(id)?.kind == .note ? "Write a note" : "Name the box"
        }
    }

    private var editPlaceholder: String {
        if case .edge = editing?.selection { return "Label (optional)" }
        return ""
    }

    private func beginEdit(_ selection: BoardModel.Selection, fresh: Bool, text: String) {
        editText = text
        editing = (selection, fresh)
    }

    private func commitEdit() {
        guard let editing else { return }
        self.editing = nil
        model.setLabel(editing.selection, editText, fresh: editing.fresh)
    }

    private func cancelEdit() {
        guard let editing else { return }
        self.editing = nil
        // A new box abandoned without a name isn't kept.
        if editing.fresh { model.setLabel(editing.selection, "", fresh: true) }
    }

    // MARK: Toolbar

    private var toolbar: some View {
        HStack(spacing: 4) {
            ForEach(BoardTool.allCases, id: \.self) { tool in
                Button { model.tool = tool } label: {
                    Text(tool.rawValue.capitalized)
                        .font(.system(size: 13, weight: .medium))
                        .foregroundColor(model.tool == tool ? .black : Theme.fg)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 7)
                        .background(RoundedRectangle(cornerRadius: 7).fill(model.tool == tool ? Color.white : .clear))
                }
                .buttonStyle(.plain)
            }
            if model.selection != nil {
                Button { model.deleteSelected() } label: {
                    Image(systemName: "trash").font(.system(size: 13)).foregroundColor(Theme.bad).padding(.horizontal, 10).padding(.vertical, 7)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Delete selected")
            }
        }
        .padding(4)
        .background(RoundedRectangle(cornerRadius: 10).fill(Color(hex: "#161616")))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.line))
    }
}
