import SwiftUI

// The interview: an orb that shows who has the floor (and the candidate's voice level), what the
// interviewer is saying, the clock, and the shared whiteboard (system design) or editor (coding).

struct InterviewView: View {
    @ObservedObject var controller: InterviewController
    @State private var confirmEnd = false
    @FocusState private var typingFocused: Bool
    // The candidate is typing code: the keyboard leaves no room for the orb.
    @State private var editingCode = false

    var body: some View {
        GeometryReader { geometry in
            let wide = geometry.size.width > geometry.size.height && geometry.size.width > 700
            VStack(spacing: 0) {
                if controller.showsClock {
                    Text(controller.clockText)
                        .font(.system(size: 14, weight: .medium).monospacedDigit())
                        .foregroundColor(controller.late ? Theme.warn : Theme.muted)
                        .padding(.bottom, 8)
                }
                if controller.drawing {
                    if wide {
                        HStack(spacing: 16) {
                            BoardView(model: controller.board)
                            stage(compact: true).frame(width: min(340, geometry.size.width * 0.32))
                        }
                        .padding(.horizontal, 16)
                    } else {
                        VStack(spacing: 12) {
                            // The keyboard takes half a phone screen: keep the board usable rather than a sliver.
                            BoardView(model: controller.board).frame(minHeight: 200, maxHeight: .infinity)
                            stage(compact: true)
                        }
                        .padding(.horizontal, 16)
                    }
                } else if controller.coding {
                    // One layout that changes shape rather than two branches: the keyboard coming up can turn a
                    // tall screen wide, and rebuilding the editor then would take the keyboard straight down again.
                    let layout = wide ? AnyLayout(HStackLayout(spacing: 16)) : AnyLayout(VStackLayout(spacing: 12))
                    layout {
                        CodePadView(model: controller.codePad,
                                    panelHeight: wide ? geometry.size.height * 0.3 : editingCode ? 80 : geometry.size.height * 0.22)
                            .frame(minHeight: wide ? nil : 220, maxHeight: .infinity)
                        stage(compact: true).frame(width: wide ? min(340, geometry.size.width * 0.32) : nil)
                    }
                    .padding(.horizontal, 16)
                } else {
                    Spacer(minLength: 0)
                    stage(compact: false).padding(.horizontal, 24)
                    Spacer(minLength: 0)
                }
                controls.padding(.vertical, 14)
            }
        }
        .onReceive(controller.codePad.$focused) { editingCode = $0 }
        .confirmationDialog("End the interview now and get your feedback?", isPresented: $confirmEnd, titleVisibility: .visible) {
            Button("End interview", role: .destructive) { controller.end() }
            Button("Keep going", role: .cancel) {}
        }
    }

    private func stage(compact: Bool) -> some View {
        VStack(spacing: compact ? 10 : 18) {
            // While typing beside the board, the keyboard leaves no room for the orb.
            if !(compact && (typingFocused || editingCode)) {
                Orb(phase: controller.phase, level: controller.level, size: compact ? 56 : 150)
            }
            if !controller.stateText.isEmpty && !(compact && typingFocused) {
                Text(controller.stateText).font(.system(size: 14, weight: .medium)).foregroundColor(Theme.muted).multilineTextAlignment(.center)
            }
            if !controller.line.isEmpty {
                ScrollView {
                    Text(controller.line)
                        .font(.system(size: compact ? 16 : 21, weight: .regular))
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 640)
                        .frame(maxWidth: .infinity)
                }
                .frame(maxHeight: compact ? (typingFocused || editingCode ? 70 : 140) : 260)
                .fixedSize(horizontal: false, vertical: true)
            }
            if let error = controller.errorText { ErrorText(text: error).frame(maxWidth: 560) }
            if controller.phase == .listening && controller.typing { typedAnswer }
        }
    }

    private var typedAnswer: some View {
        HStack(alignment: .bottom, spacing: 8) {
            Field(placeholder: "Type your answer", text: $controller.typed, lines: 2...6)
                .focused($typingFocused)
                // In system design the candidate is often naming a box when their turn comes: taking focus
                // then would close that dialog and send its text into the answer.
                // Nor pull the candidate out of the editor mid-line.
                .onAppear { if !controller.drawing && !controller.codePad.focused { typingFocused = true } }
            Button {
                controller.doneAnswering()
            } label: {
                Image(systemName: "arrow.up").font(.system(size: 16, weight: .bold)).foregroundColor(.black)
                    .frame(width: 40, height: 40).background(Circle().fill(Color.white))
            }
            .disabled(controller.typed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .accessibilityLabel("Send answer")
        }
        .frame(maxWidth: 640)
    }

    private var controls: some View {
        HStack(spacing: 12) {
            if controller.phase == .error {
                Button("Try again") { controller.retry() }.buttonStyle(PrimaryButtonStyle())
            }
            if controller.phase != .reviewing {
                Button("End interview") {
                    if controller.session?.endedAt == nil && controller.answeredAny { confirmEnd = true } else { controller.end() }
                }
                .buttonStyle(GhostButtonStyle(tint: Theme.bad))
            }
        }
    }
}

/// A soft sphere: dim while the interviewer thinks, bright while it speaks, with a ring that follows
/// the candidate's voice while it listens.
struct Orb: View {
    let phase: Phase
    let level: Double
    let size: Double
    @State private var breathe = false

    var body: some View {
        let listening = phase == .listening
        let busy = [.thinking, .transcribing, .preparing, .reviewing].contains(phase)
        ZStack {
            Circle().fill(RadialGradient(colors: [Color.white.opacity(0.12), .clear], center: .center, startRadius: 0, endRadius: size))
                .frame(width: size * 2, height: size * 2)
            Circle()
                .stroke(Color.white.opacity(0.06), lineWidth: listening ? 6 + level * 40 : 0)
                .frame(width: size + 6 + level * 40, height: size + 6 + level * 40)
                .animation(.easeOut(duration: 0.12), value: level)
            Circle()
                .fill(RadialGradient(colors: [.white, Color(hex: "#bdbdbd"), Color(hex: "#4a4a4a")], center: UnitPoint(x: 0.35, y: 0.3), startRadius: 0, endRadius: size * 0.8))
                .frame(width: size, height: size)
                .overlay(Circle().strokeBorder(phase == .error ? Theme.bad.opacity(0.6) : Color.white.opacity(0.25)))
                .opacity(busy ? (breathe ? 0.55 : 0.85) : phase == .error ? 0.4 : 1)
                .scaleEffect(phase == .speaking ? (breathe ? 1.04 : 0.98) : 1)
        }
        .frame(width: size * 1.6, height: size * 1.6)
        .onAppear {
            withAnimation(.easeInOut(duration: 1.4).repeatForever(autoreverses: true)) { breathe = true }
        }
        .accessibilityHidden(true)
    }
}
