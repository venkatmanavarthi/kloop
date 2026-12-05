import SwiftUI

// The coding interview's shared editor: the problem and the interviewer's notes on top, the candidate's
// code below with line numbers, and the interviewer's comments pinned to lines of it.

private let commentTone = Color(hex: "#f5c451")

struct CodePadView: View {
    @ObservedObject var model: CodePadModel
    var readOnly = false
    /// How tall the problem panel may grow before it scrolls.
    var panelHeight: CGFloat = 200
    @State private var panelOpen = true

    var body: some View {
        VStack(spacing: 10) {
            if !model.pad.notes.isEmpty || !model.pad.comments.isEmpty { panel }
            editor
        }
    }

    private var panel: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.easeOut(duration: 0.2)) { panelOpen.toggle() }
            } label: {
                HStack(spacing: 6) {
                    Label_(text: "Problem")
                    if !model.pad.comments.isEmpty {
                        Text("\(model.pad.comments.count) comment\(model.pad.comments.count == 1 ? "" : "s")")
                            .font(.system(size: 12, weight: .medium)).foregroundColor(commentTone)
                    }
                    Spacer()
                    Image(systemName: panelOpen ? "chevron.up" : "chevron.down")
                        .font(.system(size: 11, weight: .semibold)).foregroundColor(Theme.muted)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(panelOpen ? "Hide the problem" : "Show the problem")

            if panelOpen {
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(Array(model.pad.notes.enumerated()), id: \.offset) { i, note in
                            Text(note)
                                .font(.system(size: 15))
                                .foregroundColor(i == 0 ? Theme.fg : Color(hex: "#cfe9ff"))
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(i == 0 ? 0 : 10)
                                .background(RoundedRectangle(cornerRadius: 10).fill(i == 0 ? Color.clear : Color(hex: "#13202b")))
                        }
                        ForEach(Array(model.pad.comments.enumerated()), id: \.offset) { _, c in
                            Button { model.scroll(to: c.from) } label: {
                                (Text(c.from == c.to ? "Line \(c.from)" : "Lines \(c.from)–\(c.to)").bold() + Text(c.text.isEmpty ? "" : " \(c.text)"))
                                    .font(.system(size: 14))
                                    .foregroundColor(Color(hex: "#f5e6b8"))
                                    .multilineTextAlignment(.leading)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(.vertical, 6).padding(.horizontal, 10)
                                    .background(commentTone.opacity(0.1))
                                    .overlay(Rectangle().fill(commentTone).frame(width: 3), alignment: .leading)
                                    .clipShape(RoundedRectangle(cornerRadius: 6))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .frame(maxHeight: panelHeight)
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 14).fill(Theme.surface))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.line))
    }

    private var editor: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text(model.pad.language).font(.system(size: 13, weight: .semibold)).foregroundColor(Theme.fg)
                if !readOnly {
                    Text("Your interviewer reads your code as you write it. Dry-run it out loud.")
                        .font(.system(size: 12)).foregroundColor(Theme.muted).lineLimit(1).truncationMode(.tail)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            Rectangle().fill(Theme.line).frame(height: 1)
            CodeEditor(model: model, readOnly: readOnly)
        }
        .background(RoundedRectangle(cornerRadius: 14).fill(Color(hex: "#0f0f0f")))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.line))
        .clipShape(RoundedRectangle(cornerRadius: 14))
    }
}
