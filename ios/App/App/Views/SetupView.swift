import SwiftUI

// What the candidate is preparing for. The job description leads a job interview; elsewhere it's
// optional context after the main field.

struct SetupView: View {
    @EnvironmentObject var model: AppModel
    let kind: Kind

    @State private var jobDescription = ""
    @State private var role = ""
    @State private var company = ""
    @State private var topic = ""
    @State private var problem = ""
    @State private var language = "Python"
    @State private var focus: Focus = .mixed
    @State private var level: Level = .mid
    @State private var minutes = 45
    @State private var error: String?

    init(kind: Kind, prefill: Setup?) {
        self.kind = kind
        if let p = prefill {
            _jobDescription = State(initialValue: p.jobDescription)
            _role = State(initialValue: p.role)
            _company = State(initialValue: p.company)
            _topic = State(initialValue: p.topic ?? "")
            _problem = State(initialValue: p.problem ?? "")
            _language = State(initialValue: p.language.flatMap { codeLanguages.contains($0) ? $0 : nil } ?? "Python")
            _focus = State(initialValue: p.focus)
            _level = State(initialValue: p.level ?? .mid)
            _minutes = State(initialValue: [15, 30, 45].contains(p.minutes) ? p.minutes : 45)
        }
    }

    private var heading: String {
        switch kind {
        case .jd: return "Interview for a job"
        case .tech: return "Technical interview"
        case .system: return "System design interview"
        case .coding: return "Coding interview"
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Button("Back") { model.home() }.font(.system(size: 15, weight: .medium)).foregroundColor(Theme.muted)
                VStack(alignment: .leading, spacing: 6) {
                    Label_(text: "New interview")
                    Text(heading).font(.system(size: 30, weight: .bold))
                }

                if kind == .jd { jdField }
                if kind == .jd {
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .top, spacing: 12) { roleField; companyField }
                        VStack(alignment: .leading, spacing: 20) { roleField; companyField }
                    }
                }
                if kind == .tech {
                    field("Technology") { Field(placeholder: "e.g. React, Kubernetes, PostgreSQL, Go, AWS", text: $topic) }
                }
                if kind == .coding {
                    field("Language") { languagePicker }
                }
                if kind == .system || kind == .coding {
                    field("Problem", optional: true) {
                        Field(placeholder: kind == .coding
                                ? "e.g. Merge overlapping intervals. Leave blank and the interviewer picks one"
                                : "e.g. Design a URL shortener. Leave blank and the interviewer picks one",
                              text: $problem, lines: 1...3)
                    }
                }
                if kind != .jd { jdField }

                if kind == .jd {
                    field("Focus") {
                        Segmented(options: [(.mixed, "Mixed"), (.behavioral, "Behavioral"), (.technical, "Role skills")], selection: $focus)
                    }
                } else {
                    field("Level") {
                        Segmented(options: [(.junior, "Junior"), (.mid, "Mid"), (.senior, "Senior"), (.staff, "Staff+")], selection: $level)
                    }
                }
                field("Length") {
                    Segmented(options: [(15, "15 min"), (30, "30 min"), (45, "45 min")], selection: $minutes)
                }

                if let error { ErrorText(text: error) }
                VStack(alignment: .leading, spacing: 10) {
                    Button("Start interview", action: start).buttonStyle(PrimaryButtonStyle(large: true))
                    Text("You'll talk out loud, so find a quiet spot.").font(.system(size: 14)).foregroundColor(Theme.muted)
                }
            }
            .padding(20)
            .frame(maxWidth: 720)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    private var jdField: some View {
        field("Job description", optional: kind != .jd) {
            Field(placeholder: kind == .jd ? "Paste the posting here" : "Paste a posting to tailor the questions to that role",
                  text: $jobDescription, lines: kind == .jd ? 7...14 : 4...10)
        }
    }

    private var languagePicker: some View {
        Menu {
            Picker("Language", selection: $language) {
                ForEach(codeLanguages, id: \.self) { Text($0).tag($0) }
            }
        } label: {
            HStack {
                Text(language).font(.system(size: 16)).foregroundColor(Theme.fg)
                Spacer()
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 12, weight: .semibold)).foregroundColor(Theme.muted)
            }
            .padding(12)
            .background(RoundedRectangle(cornerRadius: 10).fill(Theme.surface))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.line))
        }
        .accessibilityLabel("Language: \(language)")
    }

    private var roleField: some View {
        field("Role", optional: true) { Field(placeholder: "Taken from the posting if blank", text: $role) }
    }

    private var companyField: some View {
        field("Company", optional: true) { Field(placeholder: "", text: $company) }
    }

    private func field<Content: View>(_ label: String, optional: Bool = false, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label_(text: label, optional: optional)
            content()
        }
    }

    private func start() {
        let trim = { (s: String) in s.trimmingCharacters(in: .whitespacesAndNewlines) }
        let setup = Setup(
            kind: kind,
            role: kind == .jd ? trim(role) : "",
            company: kind == .jd ? trim(company) : "",
            jobDescription: trim(jobDescription),
            focus: focus,
            topic: kind == .tech ? trim(topic) : nil,
            level: kind == .jd ? nil : level,
            problem: (kind == .system || kind == .coding) && !trim(problem).isEmpty ? trim(problem) : nil,
            language: kind == .coding ? language : nil,
            minutes: minutes
        )
        if kind == .jd && setup.role.isEmpty && setup.jobDescription.isEmpty {
            error = "Paste the job description, or at least name the role."
            return
        }
        if kind == .tech && (setup.topic ?? "").isEmpty {
            error = "Name the technology you want to be interviewed on."
            return
        }
        error = model.start(setup)
    }
}
