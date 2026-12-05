import Foundation

// The coding interview's shared editor, as state: the candidate types into it, the interviewer writes
// notes and comments beside it. The same behavior as the desktop app's src/renderer/code.ts, without
// running code.

@MainActor
final class CodePadModel: ObservableObject {
    @Published private(set) var pad = emptyCode()
    /// Whether the candidate is typing in the editor right now.
    @Published var focused = false
    /// A line the editor should scroll to, bumped with `scrollId` so the same line can be asked for twice.
    @Published private(set) var scrollLine = 1
    @Published private(set) var scrollId = 0
    /// Bumped when the text is replaced from outside the editor (a load or a starter), so the view resets it.
    @Published private(set) var textId = 0

    var onChange: ((CodePad) -> Void)?
    /// Whenever the candidate types, so the answer isn't handed over mid-thought.
    var onActivity: (() -> Void)?

    func load(_ next: CodePad?) {
        pad = next ?? emptyCode()
        textId += 1
        scroll(to: 1)
    }

    /// Shows the interviewer's ops.
    func apply(_ ops: CodeOps) {
        let before = pad.text
        pad = applyCodeOps(pad, ops)
        if pad.text != before { textId += 1 }
        if !ops.comment.isEmpty, let latest = pad.comments.last { scroll(to: latest.from) }
        onChange?(pad)
    }

    /// The candidate typed.
    func edit(_ text: String) {
        guard text != pad.text else { return }
        pad.text = text
        onActivity?()
        onChange?(pad)
    }

    func scroll(to line: Int) {
        scrollLine = line
        scrollId += 1
    }
}
