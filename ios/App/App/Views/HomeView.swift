import SwiftUI

// Home: the four kinds of interview, and recent interviews to resume or read the feedback for.

extension Kind {
    var name: String {
        switch self {
        case .jd: return "Job"
        case .tech: return "Technical"
        case .system: return "System design"
        case .coding: return "Coding"
        }
    }
}

func when(_ ms: Double) -> String {
    let formatter = DateFormatter()
    formatter.setLocalizedDateFormatFromTemplate("MMMdjmm")
    return formatter.string(from: Date(timeIntervalSince1970: ms / 1000))
}

func title(_ setup: Setup, _ plan: Plan?) -> String {
    switch setup.resolvedKind {
    case .tech:
        return "\(setup.topic ?? "") interview"
    case .coding:
        return "\(setup.language ?? "Coding") coding interview"
    case .system:
        guard let problem = [plan?.problem, setup.problem].compactMap({ $0 }).first(where: { !$0.isEmpty }) else { return "System design interview" }
        let short = problem
            .replacingOccurrences(of: #"^design (an? )?"#, with: "", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: #"\.$"#, with: "", options: .regularExpression)
        return "System design · \(short)"
    case .jd:
        let role = setup.role.isEmpty ? "Job description interview" : setup.role
        return setup.company.isEmpty ? role : "\(role) at \(setup.company)"
    }
}

struct HomeView: View {
    @EnvironmentObject var model: AppModel
    @State private var showAll = false
    private let recentCount = 6

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Practice an interview").font(.system(size: 32, weight: .bold))
                    Text("A spoken interview with an AI interviewer. Just talk. It listens, follows up, and gives honest feedback at the end.")
                        .font(.system(size: 16)).foregroundColor(Theme.muted)
                }

                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .top, spacing: 12) { kinds }
                    VStack(spacing: 12) { kinds }
                }

                if !model.sessions.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Label_(text: "Recent")
                            Spacer()
                            if model.sessions.count > recentCount {
                                Button(showAll ? "Show fewer" : "Show all \(model.sessions.count)") { showAll.toggle() }
                                    .font(.system(size: 14, weight: .medium)).foregroundColor(Theme.muted)
                            }
                        }
                        VStack(spacing: 8) {
                            ForEach(showAll ? model.sessions : Array(model.sessions.prefix(recentCount))) { session in
                                RecentRow(session: session)
                            }
                        }
                    }
                }
            }
            .padding(20)
            .frame(maxWidth: 860)
            .frame(maxWidth: .infinity)
        }
    }

    @ViewBuilder private var kinds: some View {
        KindCard(kind: .jd, icon: "doc.text", name: "Job description", text: "Paste a posting and get the interview for that role.")
        KindCard(kind: .tech, icon: "chevron.left.forwardslash.chevron.right", name: "Technology", text: "A deep technical round on one stack, language or tool.")
        KindCard(kind: .system, icon: "square.grid.3x1.below.line.grid.1x2", name: "System design", text: "Design a system out loud, from requirements to scale.")
        KindCard(kind: .coding, icon: "terminal", name: "Coding", text: "Solve a problem live in a shared editor while you talk it through.")
    }
}

private struct KindCard: View {
    @EnvironmentObject var model: AppModel
    let kind: Kind
    let icon: String
    let name: String
    let text: String

    var body: some View {
        Button { model.newInterview(kind) } label: {
            VStack(alignment: .leading, spacing: 8) {
                Image(systemName: icon).font(.system(size: 20)).foregroundColor(Theme.fg).frame(height: 26)
                Text(name).font(.system(size: 17, weight: .semibold)).foregroundColor(Theme.fg)
                Text(text).font(.system(size: 14)).foregroundColor(Theme.muted).multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(RoundedRectangle(cornerRadius: 14).fill(LinearGradient(colors: [Color(hex: "#ffffff0a"), Color(hex: "#ffffff03")], startPoint: .top, endPoint: .bottom)))
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Color(hex: "#ffffff1a")))
        }
        .buttonStyle(.plain)
        .frame(minWidth: 200)
    }
}

private struct RecentRow: View {
    @EnvironmentObject var model: AppModel
    let session: Session

    var body: some View {
        Button {
            session.isUnfinished ? model.resume(session) : model.showFeedback(session)
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(title(session.setup, session.plan)).font(.system(size: 15, weight: .medium)).foregroundColor(Theme.fg).lineLimit(1)
                    Text("\(session.setup.resolvedKind.name) · \(session.setup.minutes) min · \(when(session.startedAt))")
                        .font(.system(size: 13)).foregroundColor(Theme.muted).lineLimit(1)
                }
                Spacer(minLength: 8)
                pill
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(RoundedRectangle(cornerRadius: 12).fill(Theme.surface))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line))
        }
        .buttonStyle(.plain)
    }

    // The pill's tone follows the verdict; an unfinished interview gets a call to action instead.
    private var pill: some View {
        let (text, tone): (String, Color) = {
            if let feedback = session.feedback { return (feedback.verdict.title, feedback.verdict.tone) }
            if session.isUnfinished { return ("Resume", Theme.warn) }
            return ("No feedback yet", Theme.muted)
        }()
        return HStack(spacing: 6) {
            Circle().fill(tone).frame(width: 6, height: 6)
            Text(text).font(.system(size: 12, weight: .medium)).foregroundColor(tone)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(Capsule().fill(tone.opacity(0.1)))
        .overlay(Capsule().strokeBorder(tone.opacity(0.3)))
        .fixedSize()
    }
}
