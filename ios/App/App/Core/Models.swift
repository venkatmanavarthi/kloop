import Foundation

// The data the app keeps: what the candidate is preparing for, the interview itself and its feedback.
// The JSON shapes match what the earlier web-view app wrote (and the desktop app still writes), so an
// update keeps every saved interview: keys are the same, numbers are Doubles where JavaScript wrote
// fractional milliseconds, and every field that might be missing in an older record decodes leniently.

enum Kind: String, Codable, CaseIterable, Identifiable {
    case jd, tech, system, coding
    var id: String { rawValue }
}

enum Focus: String, Codable, CaseIterable, Identifiable {
    case mixed, behavioral, technical
    var id: String { rawValue }
}

enum Level: String, Codable, CaseIterable, Identifiable {
    case junior, mid, senior, staff
    var id: String { rawValue }
}

// jd needs a role or a job description, tech a topic; system's and coding's problem is optional (the
// interviewer picks one); coding has a language. Sessions saved before kinds existed have none: they're jd.
struct Setup: Codable, Equatable {
    var kind: Kind?
    var role: String = ""
    var company: String = ""
    var jobDescription: String = ""
    var focus: Focus = .mixed
    var topic: String?
    var level: Level?
    var problem: String?
    var language: String?
    var minutes: Int = 45

    var resolvedKind: Kind { kind ?? .jd }

    init(kind: Kind?, role: String = "", company: String = "", jobDescription: String = "", focus: Focus = .mixed,
         topic: String? = nil, level: Level? = nil, problem: String? = nil, language: String? = nil, minutes: Int = 45) {
        self.kind = kind
        self.role = role
        self.company = company
        self.jobDescription = jobDescription
        self.focus = focus
        self.topic = topic
        self.level = level
        self.problem = problem
        self.language = language
        self.minutes = minutes
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = try? c.decodeIfPresent(Kind.self, forKey: .kind)
        role = (try? c.decodeIfPresent(String.self, forKey: .role)) ?? ""
        company = (try? c.decodeIfPresent(String.self, forKey: .company)) ?? ""
        jobDescription = (try? c.decodeIfPresent(String.self, forKey: .jobDescription)) ?? ""
        focus = (try? c.decodeIfPresent(Focus.self, forKey: .focus)) ?? .mixed
        topic = try? c.decodeIfPresent(String.self, forKey: .topic)
        level = try? c.decodeIfPresent(Level.self, forKey: .level)
        problem = try? c.decodeIfPresent(String.self, forKey: .problem)
        language = try? c.decodeIfPresent(String.self, forKey: .language)
        minutes = (try? c.decodeIfPresent(Double.self, forKey: .minutes)).flatMap { $0 }.map { Int($0) } ?? 45
    }
}

enum Speaker: String, Codable { case interviewer, candidate }

// atMs: interview-clock time when the candidate finished this answer (candidate turns only).
// board: the whiteboard as text at that moment (system design only), so the interviewer sees what was drawn.
// code: the shared editor as text at that moment (coding only), so the interviewer reads the code as it was.
// drawn: the interviewer's whiteboard or editor blocks (JSON), kept out of `text` so they're never shown or spoken.
struct Turn: Codable, Equatable {
    var speaker: Speaker
    var text: String
    var atMs: Double?
    var board: String?
    var code: String?
    var drawn: [String]?
}

struct PlanSection: Codable, Equatable {
    var name: String
    var minutes: Double
    var goal: String
}

// One kind of interviewer and the interview-clock minute it takes over.
struct PlanManner: Codable, Equatable {
    var from: Double
    var kind: String
}

// Drafted once at the start, so the interview has a real structure and timing.
struct Plan: Codable, Equatable {
    var interviewer_name: String
    var interviewer_title: String
    // System design and coding only: the problem as the interviewer poses it, kept so a resumed interview keeps it.
    var problem: String?
    // The kinds of interviewer for this interview (keys of `manners` in Interviewer.swift) and the minute each takes over, picked at random.
    var manners: [PlanManner]?
    var sections: [PlanSection]
}

enum Verdict: String, Codable, CaseIterable {
    case needsWork = "needs work"
    case gettingThere = "getting there"
    case ready
    case strong
}

struct AnswerFeedback: Codable, Equatable {
    var question: String
    var feedback: String
    var stronger_answer: String
}

struct Feedback: Codable, Equatable {
    var verdict: Verdict
    var summary: String
    var strengths: [String]
    var improvements: [String]
    var answers: [AnswerFeedback]
}

struct Session: Codable, Identifiable, Equatable {
    var id: String
    var startedAt: Double
    var setup: Setup
    var plan: Plan?
    var turns: [Turn]
    // Interview-clock time. Saved with every turn so an interview can resume.
    var elapsedMs: Double
    // System design only: the shared whiteboard.
    var board: Board?
    // Coding only: the shared editor.
    var code: CodePad?
    var endedAt: Double?
    var feedback: Feedback?

    private enum CodingKeys: String, CodingKey {
        case id, startedAt, setup, plan, turns, elapsedMs, board, code, endedAt, feedback
    }

    init(setup: Setup) {
        id = UUID().uuidString.lowercased()
        startedAt = Date().timeIntervalSince1970 * 1000
        self.setup = setup
        plan = nil
        turns = []
        elapsedMs = 0
        board = nil
        code = nil
        endedAt = nil
        feedback = nil
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        startedAt = (try? c.decodeIfPresent(Double.self, forKey: .startedAt)).flatMap { $0 } ?? 0
        setup = try c.decode(Setup.self, forKey: .setup)
        plan = try? c.decodeIfPresent(Plan.self, forKey: .plan)
        turns = (try? c.decodeIfPresent([Turn].self, forKey: .turns)).flatMap { $0 } ?? []
        elapsedMs = (try? c.decodeIfPresent(Double.self, forKey: .elapsedMs)).flatMap { $0 } ?? 0
        board = try? c.decodeIfPresent(Board.self, forKey: .board)
        code = try? c.decodeIfPresent(CodePad.self, forKey: .code)
        endedAt = try? c.decodeIfPresent(Double.self, forKey: .endedAt)
        feedback = try? c.decodeIfPresent(Feedback.self, forKey: .feedback)
    }

    // Written the way the web app wrote it: plan, endedAt and feedback are null rather than missing.
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(startedAt, forKey: .startedAt)
        try c.encode(setup, forKey: .setup)
        try c.encode(plan, forKey: .plan)
        try c.encode(turns, forKey: .turns)
        try c.encode(elapsedMs, forKey: .elapsedMs)
        try c.encodeIfPresent(board, forKey: .board)
        try c.encodeIfPresent(code, forKey: .code)
        try c.encode(endedAt, forKey: .endedAt)
        try c.encode(feedback, forKey: .feedback)
    }

    /// Closed mid-interview (or the app quit): it can pick up where it stopped.
    var isUnfinished: Bool { endedAt == nil && feedback == nil && !turns.isEmpty }
}

// MARK: - Settings

// Who plays the interviewer. Everything but Anthropic speaks the OpenAI chat completions API.
enum LlmProvider: String, Codable, CaseIterable, Identifiable {
    case anthropic, openai, gemini, openrouter, groq, ollama
    var id: String { rawValue }
}

enum SttProvider: String, Codable, CaseIterable, Identifiable {
    case openai, deepgram, elevenlabs, groq, cartesia, typing
    var id: String { rawValue }
}

enum TtsProvider: String, Codable, CaseIterable, Identifiable {
    case openai, deepgram, elevenlabs, groq, cartesia, system
    var id: String { rawValue }
}

enum KeyName: String, Codable, CaseIterable, Identifiable {
    case anthropic, openai, gemini, openrouter, groq, deepgram, elevenlabs, cartesia
    var id: String { rawValue }
}

struct Settings: Codable, Equatable {
    var llm: LlmProvider = .anthropic
    // Per-provider overrides; an empty or missing entry means the provider's default.
    var models: [String: String] = [:]
    var voices: [String: String] = [:]
    var ollamaUrl: String = ""
    var stt: SttProvider = .openai
    var tts: TtsProvider = .openai

    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        llm = (try? c.decodeIfPresent(LlmProvider.self, forKey: .llm)).flatMap { $0 } ?? .anthropic
        models = (try? c.decodeIfPresent([String: String].self, forKey: .models)).flatMap { $0 } ?? [:]
        voices = (try? c.decodeIfPresent([String: String].self, forKey: .voices)).flatMap { $0 } ?? [:]
        ollamaUrl = (try? c.decodeIfPresent(String.self, forKey: .ollamaUrl)).flatMap { $0 } ?? ""
        stt = (try? c.decodeIfPresent(SttProvider.self, forKey: .stt)).flatMap { $0 } ?? .openai
        tts = (try? c.decodeIfPresent(TtsProvider.self, forKey: .tts)).flatMap { $0 } ?? .openai
    }

    func model(for provider: LlmProvider) -> String? {
        guard let value = models[provider.rawValue]?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
        return value
    }

    func voice(for provider: TtsProvider) -> String? {
        guard let value = voices[provider.rawValue]?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
        return value
    }
}

enum KeyState { case saved, missing }

// MARK: - Errors

/// An error whose message is meant for the candidate as written.
struct AppError: LocalizedError {
    let message: String
    var status: Int?
    init(_ message: String, status: Int? = nil) {
        self.message = message
        self.status = status
    }
    var errorDescription: String? { message }
}

func message(of error: Error) -> String {
    (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
}
