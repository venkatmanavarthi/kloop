import SwiftUI

// The review: a readiness verdict, strengths and improvements, the whiteboard or the code, question-by-question
// feedback with a stronger answer, and the transcript.

struct FeedbackView: View {
    @EnvironmentObject var model: AppModel
    let session: Session
    @StateObject private var board = BoardModel()
    @StateObject private var code = CodePadModel()
    @State private var transcriptOpen = false
    @State private var confirmDelete = false

    var body: some View {
        let fb = session.feedback
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                Button("Home") { model.home() }.font(.system(size: 15, weight: .medium)).foregroundColor(Theme.muted)

                VStack(alignment: .leading, spacing: 12) {
                    Text("\(title(session.setup, session.plan)) · \(when(session.startedAt))")
                        .font(.system(size: 13, weight: .medium)).foregroundColor(Theme.muted)
                    Text(fb?.verdict.title ?? "No feedback yet").font(.system(size: 30, weight: .bold)).foregroundColor(fb?.verdict.tone ?? Theme.fg)
                    if let fb { meter(fb.verdict) }
                    Text(fb?.summary ?? "The interview was saved before feedback finished.").font(.system(size: 16)).foregroundColor(Theme.muted)
                }

                if let fb {
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .top, spacing: 12) { lists(fb) }
                        VStack(spacing: 12) { lists(fb) }
                    }
                }

                if let drawn = session.board, !drawn.nodes.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        Label_(text: "Your whiteboard")
                        BoardView(model: board, readOnly: true).frame(height: 320)
                    }
                    .onAppear { board.load(drawn) }
                }

                if let written = session.code, !written.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        Label_(text: "Your code")
                        CodePadView(model: code, readOnly: true, panelHeight: 160).frame(height: 420)
                    }
                    .onAppear { code.load(written) }
                }

                if let answers = fb?.answers, !answers.isEmpty {
                    VStack(alignment: .leading, spacing: 12) {
                        Label_(text: "Question by question")
                        ForEach(Array(answers.enumerated()), id: \.offset) { i, a in
                            VStack(alignment: .leading, spacing: 8) {
                                Text("\(i + 1). \(a.question)").font(.system(size: 16, weight: .semibold))
                                Text(a.feedback).font(.system(size: 15)).foregroundColor(Theme.muted)
                                HStack(spacing: 10) {
                                    Rectangle().fill(Theme.good.opacity(0.6)).frame(width: 2)
                                    Text(a.stronger_answer).font(.system(size: 15)).italic()
                                }
                                .fixedSize(horizontal: false, vertical: true)
                            }
                            .padding(.vertical, 6)
                        }
                    }
                }

                VStack(alignment: .leading, spacing: 10) {
                    Button { withAnimation { transcriptOpen.toggle() } } label: {
                        HStack {
                            Label_(text: "Full transcript")
                            Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundColor(Theme.muted)
                                .rotationEffect(.degrees(transcriptOpen ? 90 : 0))
                        }
                    }
                    .buttonStyle(.plain)
                    if transcriptOpen {
                        ForEach(Array(session.turns.enumerated()), id: \.offset) { _, turn in
                            VStack(alignment: .leading, spacing: 3) {
                                Text(turn.speaker == .interviewer ? "Interviewer" : "You")
                                    .font(.system(size: 12, weight: .semibold)).foregroundColor(turn.speaker == .interviewer ? Theme.info : Theme.muted)
                                Text(turn.text).font(.system(size: 15)).textSelection(.enabled)
                            }
                        }
                    }
                }

                HStack(spacing: 12) {
                    Button(fb == nil ? "Get feedback" : "Practice this again") {
                        if fb == nil { model.reviewShown() } else { model.newInterview(session.setup.resolvedKind, prefill: session.setup) }
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    Button("Delete") { confirmDelete = true }.buttonStyle(GhostButtonStyle())
                }
            }
            .padding(20)
            .frame(maxWidth: 820)
            .frame(maxWidth: .infinity)
        }
        .confirmationDialog("Delete this interview and its feedback?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { model.delete(session) }
        }
    }

    private func meter(_ verdict: Verdict) -> some View {
        HStack(spacing: 6) {
            ForEach(Verdict.allCases, id: \.self) { step in
                VStack(alignment: .leading, spacing: 5) {
                    Capsule().fill(step.level <= verdict.level ? verdict.tone : Theme.line).frame(height: 4)
                    Text(["Needs work", "Getting there", "Ready", "Strong"][step.level - 1])
                        .font(.system(size: 11)).foregroundColor(step == verdict ? verdict.tone : Theme.dim).lineLimit(1)
                }
            }
        }
        .accessibilityHidden(true)
    }

    @ViewBuilder private func lists(_ fb: Feedback) -> some View {
        Card(tint: Theme.good) {
            Label_(text: "What went well")
            bullets(fb.strengths)
        }
        Card(tint: Theme.warn) {
            Label_(text: "What to work on")
            bullets(fb.improvements)
        }
    }

    private func bullets(_ items: [String]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text("•").foregroundColor(Theme.muted)
                    Text(item).font(.system(size: 15)).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}
