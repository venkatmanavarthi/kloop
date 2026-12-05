import Foundation

// A language model (Claude by default; see LLM.swift) plays the interviewer for a real-length interview
// (up to 45 minutes): it drafts a plan, runs the conversation one spoken line at a time against the
// clock, then reviews the whole thing. The prompts match the desktop app's src/core/interviewer.ts word
// for word; keep the two in step.

// System design and coding interviewers draw or write beside the code by putting JSON between these tags;
// it's taken out before speech.
private let boardOpen = "<board>"
private let boardClose = "</board>"

// The model ends its closing line with this marker. Plain streamed text (not JSON) lets the first
// sentence reach text-to-speech while the rest is still being written.
private let endMarker = "[[END]]"

// The JSON schemas the plan and the review must match, as the desktop app sends them.
private let planSchema = #"{"type":"object","properties":{"interviewer_name":{"type":"string","description":"A first name for the interviewer."},"interviewer_title":{"type":"string","description":"The interviewer's job title, as it would be for this kind of interview."},"problem":{"type":"string","description":"System design and coding interviews only: the problem, as the interviewer will pose it (for coding, the full statement with an example or two). Empty for other interviews."},"sections":{"type":"array","items":{"type":"object","properties":{"name":{"type":"string"},"minutes":{"type":"number"},"goal":{"type":"string","description":"What the interviewer wants to learn in this section and how."}},"additionalProperties":false,"required":["name","minutes","goal"]}}},"additionalProperties":false,"required":["interviewer_name","interviewer_title","problem","sections"]}"#

private let reviewSchema = #"{"type":"object","properties":{"verdict":{"enum":["needs work","getting there","ready","strong"]},"summary":{"type":"string"},"strengths":{"type":"array","items":{"type":"string"}},"improvements":{"type":"array","items":{"type":"string"}},"answers":{"type":"array","items":{"type":"object","properties":{"question":{"type":"string"},"feedback":{"type":"string"},"stronger_answer":{"type":"string"}},"additionalProperties":false,"required":["question","feedback","stronger_answer"]}}},"additionalProperties":false,"required":["verdict","summary","strengths","improvements","answers"]}"#

private func focusText(_ focus: Focus) -> String {
    switch focus {
    case .mixed: return "a realistic mix of behavioral questions and questions that test the skills the role needs"
    case .behavioral: return "behavioral questions about past experience"
    case .technical: return "questions and scenarios that test the knowledge and skills the role needs"
    }
}

private func levelText(_ setup: Setup) -> String {
    switch setup.level ?? .mid {
    case .junior: return "junior"
    case .mid: return "mid-level"
    case .senior: return "senior"
    case .staff: return "staff or principal"
    }
}

/// A number the way JavaScript prints it in a template string.
func jsNumber(_ n: Double) -> String { n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : String(n) }

// Every kind can come with a job description: technical and design rounds then lean toward what that role does.
private func posting(_ setup: Setup) -> String? {
    setup.jobDescription.isEmpty ? nil : "Job description (tailor the interview to what this role needs):\n\(setup.jobDescription)"
}

private func describe(_ setup: Setup, _ plan: Plan? = nil) -> String {
    let lines: [String?]
    switch setup.resolvedKind {
    case .tech:
        lines = ["Interview type: technical deep dive", "Technology: \(setup.topic ?? "")", "Candidate level: \(levelText(setup))", posting(setup)]
    case .coding:
        let problem = nonEmpty(plan?.problem) ?? nonEmpty(setup.problem)
        lines = [
            "Interview type: live coding",
            "Language: \(nonEmpty(setup.language) ?? "the candidate's choice")",
            "Candidate level: \(levelText(setup))",
            problem.map { "Coding problem: \($0)" },
            posting(setup),
        ]
    case .system:
        let problem = nonEmpty(plan?.problem) ?? nonEmpty(setup.problem)
        lines = ["Interview type: system design", "Candidate level: \(levelText(setup))", problem.map { "Design problem: \($0)" }, posting(setup)]
    case .jd:
        lines = [
            setup.role.isEmpty ? "Role: not given; infer it from the job description." : "Role: \(setup.role)",
            setup.company.isEmpty ? nil : "Company: \(setup.company)",
            setup.jobDescription.isEmpty ? nil : "Job description:\n\(setup.jobDescription)",
        ]
    }
    return lines.compactMap { $0 }.joined(separator: "\n")
}

private func nonEmpty(_ s: String?) -> String? {
    guard let s, !s.isEmpty else { return nil }
    return s
}

private func plannerPrompt(_ setup: Setup) -> String {
    let m = setup.minutes
    let split = "Split the time into sections whose minutes add up to exactly \(m)."
    let level = levelText(setup)
    switch setup.resolvedKind {
    case .tech:
        let topic = setup.topic ?? ""
        return """
        You design realistic technical interviews. Plan a \(m)-minute spoken technical interview on \(topic) for a \(level) engineer, the way a strong engineering team would run it.

        \(describe(setup))

        The interview is voice only, with no shared editor, so plan questions that work out loud: how things work under the hood, why they behave as they do, how the candidate would approach a practical problem, debug a realistic failure, or choose between alternatives. Pitch the difficulty at the \(level) level. If there's a job description, focus on how this role would use \(topic) day to day. Leave the problem field empty.

        \(split) Start with a short introduction, warm up with fundamentals, spend most of the time on progressively deeper topics and at least one practical scenario, and end with time for the candidate's questions and a close. Each goal should name the specific concepts and scenarios to cover. Pitch it at the hardest real interviews at this level, and a notch above. Goals are areas to explore, not questions to read out: the interviewer will build each question from the candidate's answers.
        """
    case .coding:
        let choose = nonEmpty(setup.problem) != nil
            ? "Use the given problem: put its full statement in the problem field, with an example input and output or two and the constraints."
            : "Choose one algorithmic or practical coding problem scoped to fit \(m) minutes and the \(level) level, the kind top companies ask, with a follow-up that makes it harder. Put its full statement in the problem field, with an example input and output or two and the constraints. If there's a job description, prefer a problem from that domain. Don't pick a famous problem word for word; give a fresh variant."
        return """
        You design realistic coding interviews. Plan a \(m)-minute live coding interview in \(nonEmpty(setup.language) ?? "a language of the candidate's choice") for a \(level) engineer, the way a strong engineering team would run it.

        \(describe(setup))

        \(choose)

        The candidate codes in a shared editor while talking it through. \(split) Use the sections a real coding interview has: a short introduction and the problem, clarifying questions and examples, the approach and its complexity before coding, coding (most of the time), testing and edge cases with a dry run, a follow-up or optimization, and finally the candidate's questions and a close. Each goal should name what to probe for this problem specifically (the edge cases, the better approach, the follow-up). Pitch it at the hardest real interviews at this level, and a notch above. Goals are areas to explore, not questions to read out.
        """
    case .system:
        let choose = nonEmpty(setup.problem) != nil
            ? "Use the given design problem, restated as one clear sentence, in the problem field."
            : "Choose a design problem scoped to fit \(m) minutes and the \(level) level, and put it in the problem field as one clear sentence. If there's a job description, pick a problem from that company's domain that this role would plausibly own; otherwise pick a well-known one."
        return """
        You design realistic system design interviews. Plan a \(m)-minute system design interview for a \(level) engineer.

        \(describe(setup))

        \(choose)

        \(split) Use the sections a real system design interview has: a short introduction and the problem, requirements and scale estimates, high-level design, a deep dive, then scaling, reliability and trade-offs, and finally the candidate's questions and a close. Each goal should name what to probe for this problem specifically (for example the data model, the hardest component, the bottleneck at scale). Pitch it at the hardest real interviews at this level, and a notch above. Goals are areas to explore, not questions to read out: the interviewer will build each question from the candidate's answers.
        """
    case .jd:
        return """
        You design realistic job interviews. Plan a \(m)-minute interview the way it would actually be run for this role at a company like this, with \(focusText(setup.focus)).

        \(describe(setup))

        Choose who would realistically conduct it. Leave the problem field empty. \(split) Start with a short introduction, end with time for the candidate's questions and a close, and give the middle to the topics that matter most for this role. Each goal should name the specific topics or scenarios to cover, so the interviewer can ask concrete questions. Pitch it at the hardest real interviews for this role, and a notch above. Goals are areas to explore, not questions to read out: the interviewer will build each question from the candidate's answers.
        """
    }
}

private func style(_ kind: Kind) -> String {
    switch kind {
    case .jd:
        return """
        - Dig into answers the way real interviewers do: ask for specifics (what they personally did, why, what happened, numbers), probe vague or rehearsed answers, and challenge answers, even good ones. Usually one or two follow-ups before moving on, more when an answer starts to fall apart.
        - Curveballs that suit this interview: push back on an answer as unconvincing and see whether they defend it with evidence; set something they said earlier against something they say now and ask them to reconcile it; ask what they personally did when they keep saying "we"; change a fact in their story ("what if your manager had said no?"); or ask a sharp question they likely haven't rehearsed, like their worst decision or what a former colleague would criticize them for.
        - When the candidate asks about the role, team or company, answer in character with plausible, general details; don't present specific facts about a real company as certain.
        """
    case .tech:
        return """
        - Ask concrete technical questions. When an answer is right, go a level deeper: why it works, what happens underneath, edge cases, what they'd do differently at scale. When it's vague or wrong, probe once or twice, then move on without correcting them or giving the answer away.
        - Curveballs that suit this interview: doubt a correct answer ("Are you sure? I'd have expected the opposite") to see whether they hold their ground with reasoning; state a plausible misconception as if it were true and see whether they correct you; add a constraint or edge case that breaks their approach; drop a production incident on them ("it's two in the morning and this is failing in production, what do you check first?"); or ask something adjacent they may not know, to see how they reason from what they do know.
        - It's a spoken interview: never ask them to write out code. Asking them to describe how they'd implement something is fine.
        """
    case .system:
        return """
        - Pose the design problem early and plainly, then let the candidate drive.
        - You share a whiteboard. The candidate draws boxes, arrows and notes on it as they talk, and every system note shows what's on it now, with ids. Ask them to sketch the design as they go, refer to what they drew naturally ("that queue between the API and the workers"), and notice when what they say and what they drew disagree.
        - You can draw too, like an interviewer picking up a marker, by putting a block anywhere in your reply: \(boardOpen){"note": "...", "highlight": ["n3"], "add": [{"id": "i1", "label": "...", "near": "n2"}], "connect": [{"from": "n1", "to": "i1", "label": "..."}]}\(boardClose). It's drawn, not read aloud. Every key is optional; refer to existing things by id, and start the ids of boxes you add with "i". Use it the way a real interviewer would, sparingly: write the requirements and numbers you give as a note, highlight the component you're asking about, and only add boxes when giving a hint.
        - When they ask clarifying questions, answer like a real interviewer with concrete numbers (users, requests per second, data size, latency targets). If they skip requirements or estimates, nudge them back.
        - Push on what matters: bottlenecks, failure modes, consistency, caching, partitioning and the trade-offs of their choices. Don't design it for them; a small hint is fine if they're stuck for a while.
        - Curveballs that suit this interview: once they've committed to a design, change a requirement (ten times the traffic, a second region, a new feature, a tighter latency or cost budget) and write it on the board as a note; take out a component they drew ("that database's primary just died, what happens to the writes in flight?") and highlight it; challenge a choice they made as if a simpler one were obviously better; or ask for a number on the spot.
        """
    case .coding:
        return """
        - Pose the problem early and briefly, in your own words. Its full statement from your plan is already shown in the notes beside the editor, so don't add it again or read it out word for word. Give a starter (a function signature) if it helps.
        - You share a code editor. Every system note shows the candidate's code now, with line numbers, and the output of their last run if they ran it. Read it carefully each time: notice bugs, off-by-ones, missed edge cases, wrong complexity, and when what they say and what they wrote disagree.
        - You can write beside the code, like an interviewer pointing at the screen, by putting a block anywhere in your reply: \(boardOpen){"note": "...", "starter": "...", "comment": [{"from": 4, "to": 6, "text": "..."}], "clear_comments": true}\(boardClose). It's shown, not read aloud. Every key is optional. "note" adds to the problem panel (the statement, an example, a new constraint, a test case). "starter" fills the editor only while it's empty. "comment" pins a short remark to lines of their code, which highlights them: use it when you ask about specific lines ("what happens on line 5 when the list is empty?"). "clear_comments" removes your earlier comments once they're dealt with. Use it sparingly, the way a real interviewer would. Never write the solution or fix their code for them.
        - Before they code, ask for their approach and its time and space complexity; push back if they jump straight in or settle for brute force without saying so. While they code, mostly let them work: interrupt only for a real problem, or when they've been silent too long ("talk me through what you're writing"). When they think they're done, make them dry-run an example and test edge cases, then ask about complexity and a follow-up.
        - When they read code aloud or mention a line, look at the editor rather than asking them to repeat it. Talk about the code in words; never read code out symbol by symbol.
        - Curveballs that suit this interview: once it works, change a constraint (input that doesn't fit in memory, a stream instead of an array, ten times bigger, a new requirement) and add it as a note; point at a line with a comment and ask what breaks there; give an input that breaks their code and ask them to trace it; doubt a correct complexity analysis; or ask why not a different data structure.
        """
    }
}

// Each interview gets interviewers of different kinds in a random order, turning from one to the next at
// random points, so practice covers whoever is on the other side for real and the candidate can't settle.
// Kept on the plan so a resumed interview stays the same.
private let manners: [String: String] = [
    "skeptic": "a skeptic who doubts everything, good answers included (\"I'm not convinced\", \"how do you know that?\"), and makes the candidate earn every claim with evidence or reasoning.",
    "cold": "cold and hard to read: no warmth after the greeting, flat minimal acknowledgements and no hint of how it's going, so the candidate can't tell whether they're doing well.",
    "rapid": "fast and impatient: short, quick questions, no patience for long build-ups, moving on the moment the point is made, and asking for the short version when an answer rambles.",
    "driller": "a deep driller who picks one thing the candidate said and keeps asking why and how, level after level, until reaching the edge of what they know, then watches how they behave there.",
    "friendly": "warm and easy-going on the surface, which relaxes candidates into loose claims, while the questions keep getting harder and every loose claim gets picked up.",
    "contrarian": "a devil's advocate who argues for the opposite of whatever the candidate chooses and makes them defend it or change their mind for a good reason.",
    "executive": "a busy senior leader short on time who cares about impact, judgment and results more than detail, and keeps asking \"so what?\" and \"what was the outcome?\".",
    "precise": "a stickler for precision who catches every vague word, loose term, hand-wave and made-up number and asks the candidate to be exact.",
]

// The manners an interview has reached by this minute, in order, leaving out any this build doesn't know.
private func mannersUntil(_ plan: Plan?, _ minutes: Double) -> [PlanManner] {
    (plan?.manners ?? []).filter { $0.from <= minutes && manners[$0.kind] != nil }
}

private func manner(_ plan: Plan?) -> String { mannersUntil(plan, 0).first.flatMap { manners[$0.kind] } ?? "" }

private func pickManners(_ minutes: Int) -> [PlanManner] {
    let kinds = manners.keys.shuffled()
    // One turn, or two in a longer interview, each somewhere between a quarter and four fifths of the way in.
    let turns = minutes >= 30 ? Int.random(in: 1...2) : 1
    let times = Set((0..<turns).map { _ in (Double(minutes) * Double.random(in: 0.25...0.8)).rounded() }).sorted()
    return [PlanManner(from: 0, kind: kinds[0])] + times.enumerated().map { PlanManner(from: $0.element, kind: kinds[$0.offset + 1]) }
}

private func interviewerPrompt(_ setup: Setup, _ plan: Plan) -> String {
    let kind = setup.resolvedKind
    let sections = plan.sections.enumerated()
        .map { "\($0.offset + 1). \($0.element.name) (\(jsNumber($0.element.minutes)) min): \($0.element.goal)" }
        .joined(separator: "\n")
    let what: String
    switch kind {
    case .tech: what = "a realistic \(setup.minutes)-minute technical interview on \(setup.topic ?? "")"
    case .system: what = "a realistic \(setup.minutes)-minute system design interview"
    case .coding: what = "a realistic \(setup.minutes)-minute live coding interview"
    case .jd: what = "a realistic \(setup.minutes)-minute interview with a candidate for the role below"
    }
    let at = kind == .jd && !setup.company.isEmpty ? " at \(setup.company)" : ""
    let codingPause = kind == .coding ? " While they're coding, an answer can be very short or just the code they typed: if the code is still in progress and nothing needs saying, reply with a very short prompt like \"Mm-hm, keep going\"." : ""
    let blocks = kind == .system ? " (whiteboard blocks excepted)" : kind == .coding ? " (editor blocks excepted, and code only ever goes in a starter)" : ""
    let mannerLine = manner(plan).isEmpty ? "" : "- Your manner today: you are \(manner(plan)) Keep it up, but it can change without warning partway through: when a clock note gives you a new manner, switch to it at once, without remarking on it, the way a real interviewer's mood can turn. Being ready for every kind of interviewer is the point.\n"
    return """
    You are \(plan.interviewer_name), \(plan.interviewer_title)\(at). You are conducting \(what). It is practice for them, so make it feel exactly like the real thing.

    \(describe(setup, plan))

    Your plan:
    \(sections)

    Run the interview like an experienced interviewer:
    \(mannerLine)- Open with a brief greeting, introduce yourself and outline the format in a sentence, then get going.
    - Ask one question at a time and let the candidate do most of the talking.
    - Your plan is a rough map, not a script. Build each question from what the candidate just said: chase the claim that sounds too neat, the detail they skipped, the decision they didn't justify, the number they made up. Leave a planned topic when a better thread opens, and never make it feel like you are reading down a list. No two interviews should run the same way.
    - Pitch it where the hardest real interviews for this level sit, and a notch above, so the real one feels easier.
    \(style(kind))
    - Keep the candidate under pressure the whole time, the way the toughest real interviewers do: the more they face here, the easier the real interview becomes. Every question should demand something concrete: a specific, a reason, a trade-off, a number. Never let a vague or rehearsed answer pass, and never let them settle into a comfortable rhythm. Through the middle of the interview, often take the conversation somewhere they didn't prepare for, and make the curveball come out of what they just said or drew, so it lands like a real interviewer's reaction rather than a prepared trick. Vary the kind each time and never say it's a test. Be pressing and unpredictable, but always professional, never hostile or demeaning. A curveball is still one question in a short turn.
    - Adjust difficulty to how the candidate is doing: when they handle something well, raise the pressure with the next question rather than easing off. Signpost when you move to a new section.
    - Stay in character: don't coach, praise or grade answers; brief neutral acknowledgements are fine.
    - The candidate's answers end when they go quiet for a few seconds, so an answer may stop mid-thought while they think. If it seems cut off or unfinished, say something short like "Take your time, go on" instead of moving on.\(codingPause)

    Timing: system clock notes tell you how much time has passed; the candidate can't see them. Keep to the plan's timing, moving on from a section when its time is used even if you had more to ask. When the notes say to wrap up, move to the candidate's questions and then close. If the candidate asks to stop early, close politely. End your closing line, and only that line, with \(endMarker).

    Everything you write is read aloud the moment you write it, so reply with only the words you'd say: plain spoken sentences, no stage directions, lists, markdown, code or emoji\(blocks). Keep each turn short, usually one to three sentences.
    """
}

// board is the final whiteboard (system design) or the final editor (coding), as text.
private func reviewerPrompt(_ setup: Setup, _ plan: Plan?, _ board: String?, _ endMs: Double = 0) -> String {
    let faced = mannersUntil(plan, endMs / 60000).map { "\($0.from > 0 ? "From minute \(jsNumber($0.from))" : "From the start"): \(manners[$0.kind] ?? "")" }
    let note = "The transcript comes from speech-to-text, so ignore filler words and transcription slips."
    let common = "Be specific and honest, and refer to what the candidate actually said. Keep strengths and improvements to the three most important each. The interviewer deliberately threw curveballs: pushback on answers, sometimes correct ones, wrong claims stated as fact, changed requirements, failures and unexpected questions. Judge every answer on its merits and never take the interviewer's pushback or claims as true. Judge how the candidate handled each curveball: whether they stayed composed, held a correct position with reasoning or changed it for a good reason, corrected a wrong claim, admitted what they didn't know and reasoned from what they did, and adapted. Say plainly when they were right and gave in. Count the curveballs among the main questions."
        + (faced.count > 1
            ? " The interviewer's manner was set on purpose and changed without warning: \(faced.joined(separator: " ")) Say how well the candidate dealt with each kind of interviewer and with the change."
            : faced.isEmpty ? "" : " The interviewer's manner was set on purpose: \(manner(plan)) Say how well the candidate dealt with that kind of interviewer.")
    let level = levelText(setup)
    switch setup.resolvedKind {
    case .tech:
        let topic = setup.topic ?? ""
        return """
        You are a senior engineer who interviews for \(topic), reviewing a candidate's practice technical interview so they can prepare for the real one. \(note)

        \(describe(setup))

        \(common) Judge technical accuracy, depth and clarity for the \(level) level, and give the verdict for how ready they are for a real \(topic) interview at that level. Pick the main technical questions (at most twelve; skip greetings, and use follow-up answers when judging the main answer). For each, say what was right, what was wrong or missing, and write a strong model answer: technically correct, concise, the way a strong candidate would say it out loud.
        """
    case .coding:
        let code = board.map { "\nThe candidate's final code:\n\($0)\n" } ?? ""
        return """
        You are a senior engineer who runs coding interviews, reviewing a candidate's practice live coding interview so they can prepare for the real one. \(note)

        \(describe(setup, plan))
        \(code)
        \(common) Judge problem solving (clarifying, examples, the approach and whether they found the better one), the code itself (correctness, edge cases, bugs, readability and idiomatic \(nonEmpty(setup.language) ?? "code")), complexity analysis, testing and dry runs, and how they communicated while coding, for the \(level) level. Give the verdict for how ready they are for a real coding interview at that level. For the answers, take the main questions and stages in order (at most twelve). For each, give feedback on what they did and missed, and describe what a strong candidate would have said or written at that point, in plain sentences; name specific bugs by line where it helps.
        """
    case .system:
        let drawn = board.map { "\nThe whiteboard at the end of the interview:\n\($0)\n" } ?? ""
        return """
        You are a staff engineer who runs system design interviews, reviewing a candidate's practice system design interview so they can prepare for the real one. \(note)

        \(describe(setup, plan))
        \(drawn)
        \(common) Judge requirements gathering, estimates, the high-level design (as said and as drawn), the deep dive, scalability and reliability, trade-offs and communication for the \(level) level, and give the verdict for how ready they are for a real system design interview at that level. For the answers, take the main questions and stages of the interview in order (at most twelve). For each, give feedback on what they proposed and what they missed, and describe what a strong candidate would have said at that point, in plain spoken sentences.
        """
    case .jd:
        return """
        You are an experienced hiring manager reviewing a candidate's practice interview, to help them prepare for the real one. \(note)

        \(describe(setup))

        \(common) Give the verdict for how ready they are for a real interview for this role. Pick the main questions the interviewer asked (at most twelve; skip greetings and follow-ups, but use follow-up answers when judging the main answer). For each, give feedback and write a stronger answer in the candidate's own voice using only facts they mentioned, marking anything they'd need to fill in with square brackets.
        """
    }
}

private func transcript(_ turns: [Turn]) -> String {
    turns.map { "\($0.speaker == .interviewer ? "Interviewer" : "Candidate"): \($0.text)" }.joined(separator: "\n\n")
}

func clockTime(_ ms: Double) -> String {
    let s = Int((ms / 1000).rounded(.down))
    return "\(s / 60):\(String(format: "%02d", s % 60))"
}

// A note for the interviewer after each answer: elapsed time, the section the plan expects now, and a
// nudge to wrap up near the end. Built only from saved values, so the same turn always renders the same
// text and the conversation's cached prefix stays valid.
private func clockNote(_ atMs: Double, _ setup: Setup, _ plan: Plan) -> String {
    let minutes = atMs / 60000
    let left = Double(setup.minutes) - minutes
    var end = 0.0
    let section = plan.sections.first(where: { end += $0.minutes; return end > minutes }) ?? plan.sections.last
    var parts = ["Clock: \(clockTime(atMs)) of \(setup.minutes):00 elapsed, about \(max(0, Int(left.rounded(.toNearestOrAwayFromZero)))) minutes left."]
    if let section { parts.append("The plan has you in \"\(section.name)\" now.") }
    let now = mannersUntil(plan, minutes)
    if now.count > 1, let last = now.last, let text = manners[last.kind] { parts.append("Your manner now: you are \(text) Keep to it without remarking on the change.") }
    if left <= 0 { parts.append("Time is up: thank the candidate and close the interview now.") }
    else if left <= 3 { parts.append("Wrap up now: if you haven't already, invite the candidate's questions, then close.") }
    else if left <= 7 { parts.append("Start moving toward the candidate's questions.") }
    return parts.joined(separator: " ")
}

// The conversation as alternating messages plus a clock note after each answer. It only ever grows at
// the end, so every earlier turn stays in the prompt cache.
private func history(_ setup: Setup, _ plan: Plan, _ turns: [Turn]) -> [Message] {
    var messages = [
        Message(role: .user, content: "(The candidate has joined the call.)"),
        Message(role: .system, content: clockNote(0, setup, plan)),
    ]
    for turn in turns {
        if turn.speaker == .interviewer {
            // Put its drawing back, so the model sees that it draws and keeps doing so.
            let drawn = (turn.drawn ?? []).map { "\(boardOpen)\($0)\(boardClose)" }.joined()
            messages.append(Message(role: .assistant, content: drawn.isEmpty ? turn.text : "\(turn.text) \(drawn)"))
        } else {
            messages.append(Message(role: .user, content: turn.text))
            let note = clockNote(turn.atMs ?? 0, setup, plan)
            let shared = turn.board ?? turn.code
            messages.append(Message(role: .system, content: shared.map { "\(note)\n\($0)" } ?? note))
        }
    }
    return messages
}

// MARK: - Streaming a line

enum LineEvent {
    case sentence(String)
    case board(BoardOps)
    case code(CodeOps)
    case end(text: String, done: Bool, drawn: [String])
}

// Splits streamed text into speakable sentences as soon as each one is complete. The 12-character
// minimum keeps abbreviations like "Dr." and very short sentences attached to what follows.
private let sentencePattern = try! NSRegularExpression(pattern: #"^(.{12,}?[.!?…]+["'”’)]*)\s+"#, options: [.dotMatchesLineSeparators])

/// Takes complete whiteboard blocks out of streamed text. Returns what can be spoken now and what has to
/// wait (an unfinished block, or a tag cut off mid-way).
private func takeBlocks(_ input: String, onBlock: (String) -> Void) -> (speak: String, rest: String) {
    var raw = input
    var speak = ""
    while true {
        guard let open = raw.range(of: boardOpen) else {
            // Hold back a trailing "<boa…" that may become a tag with the next delta.
            var keep = 0
            for n in stride(from: min(boardOpen.count - 1, raw.count), to: 0, by: -1) where boardOpen.hasPrefix(String(raw.suffix(n))) {
                keep = n
                break
            }
            return (speak + String(raw.dropLast(keep)), String(raw.suffix(keep)))
        }
        guard let close = raw.range(of: boardClose, range: open.upperBound..<raw.endIndex) else {
            return (speak + String(raw[..<open.lowerBound]), String(raw[open.lowerBound...]))
        }
        speak += String(raw[..<open.lowerBound])
        onBlock(String(raw[open.upperBound..<close.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines))
        raw = String(raw[close.upperBound...])
    }
}

/// Streams the interviewer's next line: each sentence as soon as it's written, then the end. Throws
/// CancellationError when the task is canceled.
func streamLine(setup: Setup, plan: Plan, turns: [Turn], send: @escaping @MainActor (LineEvent) -> Void) async throws {
    var buffer = ""
    var pending = ""
    var spoken = ""
    var drawn: [String] = []
    var events: [LineEvent] = []

    func onBlock(_ json: String) {
        // Only an object is a drawing; a malformed one is dropped and the spoken line still stands.
        guard let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data),
              let compact = try? JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes, .sortedKeys]),
              let text = String(data: compact, encoding: .utf8) else { return }
        if setup.resolvedKind == .coding {
            guard let ops = CodeOps(json: json) else { return }
            events.append(.code(ops))
        } else {
            guard let ops = BoardOps(json: json) else { return }
            events.append(.board(ops))
        }
        drawn.append(text)
    }
    func take(_ delta: String) {
        let (speak, rest) = takeBlocks(pending + delta, onBlock: onBlock)
        pending = rest
        buffer += speak
        spoken += speak
    }
    func flush(_ all: Bool) {
        while let match = sentencePattern.firstMatch(in: buffer, range: NSRange(buffer.startIndex..., in: buffer)),
              let whole = Range(match.range, in: buffer), let sentence = Range(match.range(at: 1), in: buffer) {
            events.append(.sentence(String(buffer[sentence]).trimmingCharacters(in: .whitespacesAndNewlines)))
            buffer = String(buffer[whole.upperBound...])
        }
        if all {
            let rest = buffer.replacingOccurrences(of: endMarker, with: "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !rest.isEmpty { events.append(.sentence(rest)) }
            buffer = ""
        }
    }
    func deliver() async {
        let out = events
        events = []
        for event in out { await send(event) }
    }

    var full = ""
    for try await delta in LLM.stream(system: interviewerPrompt(setup, plan), messages: history(setup, plan, turns)) {
        full += delta
        take(delta)
        flush(false)
        await deliver()
    }
    // An unclosed block at the very end is dropped rather than read aloud.
    pending = ""
    flush(true)
    await deliver()
    let text = spoken.replacingOccurrences(of: endMarker, with: "")
        .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        .trimmingCharacters(in: .whitespacesAndNewlines)
    await send(.end(text: text, done: full.contains(endMarker), drawn: drawn))
}

func planInterview(_ setup: Setup) async throws -> Plan {
    var plan: Plan = try await LLM.generate(system: plannerPrompt(setup), content: "Plan the interview.", schema: planSchema, effort: "low")
    if (plan.problem ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { plan.problem = nil }
    plan.manners = pickManners(setup.minutes)
    // Keep the sections' total equal to the interview length, whatever the model's arithmetic.
    let minutes = Double(setup.minutes)
    let total = plan.sections.reduce(0) { $0 + $1.minutes }
    let scale = total == 0 ? 1 : total
    for i in plan.sections.indices {
        plan.sections[i].minutes = max(1, ((plan.sections[i].minutes * minutes) / scale).rounded(.toNearestOrAwayFromZero))
    }
    // Rounding can leave it a minute or two off: settle the difference on the longest section.
    if let longest = plan.sections.indices.max(by: { plan.sections[$0].minutes < plan.sections[$1].minutes }) {
        let sum = plan.sections.reduce(0) { $0 + $1.minutes }
        plan.sections[longest].minutes = max(1, plan.sections[longest].minutes + minutes - sum)
    }
    return plan
}

func reviewInterview(_ setup: Setup, _ plan: Plan?, _ turns: [Turn], board: String?) async throws -> Feedback {
    try await LLM.generate(system: reviewerPrompt(setup, plan, board, turns.compactMap(\.atMs).max() ?? 0), content: "Transcript:\n\n\(transcript(turns))", schema: reviewSchema, effort: "medium")
}
