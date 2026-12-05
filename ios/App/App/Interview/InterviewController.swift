import Foundation
import UIKit

// A spoken interview: the interviewer's lines stream in and are voiced sentence by sentence, the
// candidate answers out loud (or types), the clock runs, and at the end the whole thing is reviewed.
// The same behavior as the desktop app's src/renderer/practice.ts.

enum Phase: Equatable { case preparing, thinking, speaking, listening, transcribing, reviewing, error }

@MainActor
final class InterviewController: ObservableObject {
    @Published private(set) var phase: Phase = .thinking
    @Published private(set) var stateText = ""
    @Published private(set) var line = ""
    @Published private(set) var clockText = ""
    @Published private(set) var late = false
    @Published private(set) var level: Double = 0
    @Published private(set) var errorText: String?
    @Published private(set) var typing = false
    @Published var typed = ""
    @Published private(set) var session: Session?

    let board = BoardModel()
    let codePad = CodePadModel()

    /// Called when the interview is over: with the session for its feedback, or nil to go home.
    var onFinished: ((Session?) -> Void)?

    private var retryStep: (() -> Void)?
    // Bumped whenever the interview ends, so late async results from an old run are ignored.
    private var run = 0
    private var lineTask: Task<Void, Never>?
    private let voice = Voice()
    private var voiceQueue: Task<Void, Never> = Task {}
    private var boardSave: Task<Void, Never>?

    // MARK: Clock
    // Real time from the first question. The interviewer sees it after every answer and paces the plan by it.

    private var clockBase: Double = 0
    private var clockSince: Date?
    private var clockTimer: Timer?

    private var elapsed: Double { clockBase + (clockSince.map { Date().timeIntervalSince($0) * 1000 } ?? 0) }

    private func runClock(_ on: Bool) {
        if on && clockSince == nil { clockSince = Date() }
        if !on, clockSince != nil {
            clockBase = elapsed
            clockSince = nil
        }
    }

    private func renderClock() {
        guard session != nil else { return }
        let ms = elapsed
        session!.elapsedMs = ms
        clockText = "\(clockTime(ms)) / \(session!.setup.minutes):00"
        late = ms > Double(session!.setup.minutes) * 60000
    }

    var showsClock: Bool { phase != .reviewing && phase != .preparing }
    var drawing: Bool { session?.setup.resolvedKind == .system && phase != .reviewing }
    var coding: Bool { session?.setup.resolvedKind == .coding && phase != .reviewing }

    init() {
        // The candidate draws while they talk. Drawing counts as still answering: it holds off the silence
        // that ends an answer, and drawing after the answer was handed over takes it back, like speaking would.
        board.onChange = { [weak self] next in
            guard let self, self.session?.setup.resolvedKind == .system else { return }
            self.session!.board = next
            self.scheduleSave()
        }
        board.onActivity = { [weak self] in
            guard let self else { return }
            if self.phase == .listening { self.lastVoice = Date() }
            // Only take an answer back when there is one: not during the opening line or after a resume.
            else if !self.typing, self.mic.running,
                    self.phase == .transcribing || (self.phase == .thinking && self.session?.turns.last?.speaker == .candidate) {
                self.keepAnswering(self.run)
            }
        }
        // The editor works like the whiteboard: typing counts as still answering, and the interviewer reads
        // the code with each answer.
        codePad.onChange = { [weak self] next in
            guard let self, self.session?.setup.resolvedKind == .coding else { return }
            self.session!.code = next
            self.scheduleSave()
        }
        codePad.onActivity = { [weak self] in
            guard let self else { return }
            if self.phase == .listening { self.lastVoice = Date() }
        }
        mic.onLevel = { [weak self] level in self?.tick(level) }
    }

    // Saves the session a moment after the whiteboard or editor changes. It saves the session as it is
    // when the timer fires, not as it was when it was set: an interviewer's turn that ends meanwhile would
    // otherwise be written over by the older copy.
    private func scheduleSave() {
        boardSave?.cancel()
        boardSave = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 800_000_000)
            guard !Task.isCancelled, let snapshot = self?.session else { return }
            try? await SessionStore.shared.save(snapshot)
        }
    }

    // MARK: Phases

    private func setPhase(_ next: Phase) {
        phase = next
        let who = session?.plan.map { "\($0.interviewer_name) · \($0.interviewer_title)" } ?? ""
        switch next {
        case .listening: stateText = typing ? "Your turn" : "Listening"
        case .speaking, .thinking, .transcribing: stateText = who
        case .preparing: stateText = "Your interviewer is joining…"
        case .reviewing: stateText = "Reviewing your interview…"
        case .error: stateText = "Something went wrong"
        }
        if next != .listening { level = 0 }
        if next != .error { errorText = nil }
    }

    private func fail(_ error: Error, retry: @escaping () -> Void) {
        // Drop whatever was still queued to be said or handled for the step that failed.
        run += 1
        voiceQueue.cancel()
        voiceQueue = Task {}
        stopAudio()
        meterOn = false
        retryStep = retry
        setPhase(.error)
        errorText = message(of: error)
    }

    func retry() { retryStep?() }

    // MARK: Starting

    private func enter(_ s: Session, settings: Settings) {
        run += 1
        session = s
        if s.setup.resolvedKind == .system { board.load(s.board) }
        if s.setup.resolvedKind == .coding {
            if session!.code == nil { session!.code = emptyCode(s.setup.language) }
            codePad.load(session!.code)
        }
        typing = settings.stt == .typing
        clockBase = s.elapsedMs
        clockSince = nil
        carried = ""
        clockTimer?.invalidate()
        clockTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.renderClock() }
        }
        renderClock()
        line = ""
        UIApplication.shared.isIdleTimerDisabled = true
    }

    func start(_ setup: Setup) {
        enter(Session(setup: setup), settings: SettingsStore.load())
        prepare()
    }

    // The interviewer drafts the interview's structure and timing once; the clock starts when it's ready.
    private func prepare() {
        let current = run
        setPhase(.preparing)
        Task {
            do {
                let plan = try await planInterview(session!.setup)
                guard current == run else { return }
                session!.plan = plan
                // A coding problem goes up beside the editor before the interviewer says a word.
                if session!.setup.resolvedKind == .coding, let problem = plan.problem, session!.code?.notes.isEmpty ?? true {
                    var code = session!.code ?? emptyCode(session!.setup.language)
                    code.notes = [problem]
                    session!.code = code
                    codePad.load(code)
                }
                try? await SessionStore.shared.save(session!)
                runClock(true)
                interviewerTurn()
            } catch {
                if current == run { fail(error) { self.prepare() } }
            }
        }
    }

    func resume(_ s: Session) {
        enter(s, settings: SettingsStore.load())
        guard s.plan != nil else { return prepare() }
        runClock(true)
        guard let last = s.turns.last, last.speaker == .interviewer else { return interviewerTurn() }
        // The interviewer was waiting for an answer: ask the question again, then listen.
        let current = run
        setPhase(.speaking)
        line = last.text
        voiceQueue = Task {}
        enqueueSentence(last.text, current)
        let queue = voiceQueue
        Task {
            await queue.value
            if current == run { listen() }
        }
    }

    // MARK: The interviewer speaks
    // The reply streams in sentence by sentence. Each sentence's audio is requested the moment it
    // arrives, so the first one plays while the rest are still being written and voiced.

    private func interviewerTurn() {
        let current = run
        guard let s = session, let plan = s.plan else { return }
        setPhase(.thinking)
        voiceQueue = Task {}
        var first = true
        // The candidate's answer stays on screen until the interviewer actually starts replying.
        let started = { [weak self] in
            guard let self, first else { return }
            first = false
            self.line = ""
            self.meterOn = false
            self.setPhase(.speaking)
        }
        lineTask?.cancel()
        lineTask = Task {
            do {
                try await streamLine(setup: s.setup, plan: plan, turns: s.turns) { event in
                    guard current == self.run else { return }
                    switch event {
                    case .board(let ops):
                        started()
                        self.board.apply(ops)
                    case .code(let ops):
                        started()
                        self.codePad.apply(ops)
                    case .sentence(let text):
                        started()
                        self.line = "\(self.line) \(text)".trimmingCharacters(in: .whitespaces)
                        self.enqueueSentence(text, current)
                    case .end(let text, let done, let drawn):
                        self.lineTask = nil
                        self.session!.turns.append(Turn(speaker: .interviewer, text: text, drawn: drawn.isEmpty ? nil : drawn))
                        let snapshot = self.session!
                        Task { try? await SessionStore.shared.save(snapshot) }
                        let queue = self.voiceQueue
                        Task {
                            await queue.value
                            guard current == self.run else { return }
                            if done { self.finish() } else { self.listen() }
                        }
                    }
                }
            } catch is CancellationError {
            } catch {
                guard current == run else { return }
                lineTask = nil
                fail(error) { self.interviewerTurn() }
            }
        }
    }

    private func enqueueSentence(_ text: String, _ current: Int) {
        // A voice failure shouldn't stop the interview: the words are on screen.
        let clip = Task { () -> Result<AudioClip?, Error> in
            do { return .success(try await Speech.speak(text)) } catch { return .failure(error) }
        }
        let previous = voiceQueue
        voiceQueue = Task { [voice] in
            await previous.value
            let result = await clip.value
            guard current == self.run, !Task.isCancelled, case .success(let audio) = result else { return }
            // nil means the system voice.
            if let audio { await voice.play(audio) } else { await voice.speakWithSystemVoice(text) }
        }
    }

    private func stopAudio() {
        lineTask?.cancel()
        lineTask = nil
        voice.stop()
    }

    // MARK: The candidate answers
    // Hands-free, like a real call: the answer ends when the candidate goes quiet. Speech is cut into
    // chunks at natural pauses and each chunk is transcribed while they keep talking, so when they finish
    // only the last few seconds still need transcribing.
    //
    // Going quiet to think shouldn't hand the turn over for good: until the interviewer's first sentence
    // arrives the mic stays open, and if the candidate starts talking again the reply is canceled and the
    // new speech is added to the same answer. Never while the interviewer speaks, so its voice can't
    // interrupt itself.

    private let voiceLevel = 0.06 // Peak level that counts as speech.
    private let pauseMs = 600.0 // A pause this long closes a chunk…
    private let minChunkMs = 2000.0 // …once the chunk is at least this long.
    private let resumeMs = 250.0 // Speech this long after the answer ended means the candidate is still going.
    // This much silence after speaking ends the answer. System design answers have longer thinking pauses.
    // Coding answers have the longest: the candidate is often typing and thinking at once.
    private var endMs: Double {
        switch session?.setup.resolvedKind {
        case .coding: return 4500
        case .system: return 3500
        default: return 2600
        }
    }

    private struct Chunk { let url: URL; var text: Task<String, Error> }

    private let mic = Microphone()
    private var meterOn = false
    private var recording = false
    private var chunks: [Chunk] = []
    private var chunkStart = Date()
    private var heardInChunk = false
    private var heardAny = false
    private var lastVoice = Date()
    private var voiceSince: Date?
    // Text of an answer the candidate carried on with after the interviewer had started to reply.
    private var carried = ""
    // Bumped each time an answer is handed over or taken back, so a stale transcription is dropped.
    private var answerId = 0

    private func transcribeTask(_ url: URL) -> Task<String, Error> {
        Task { try await Speech.transcribe(AudioClip(data: try Data(contentsOf: url), mime: "audio/mp4")) }
    }

    private func addChunk(_ url: URL?) {
        guard let url else { return }
        chunks.append(Chunk(url: url, text: transcribeTask(url)))
    }

    private func listen(note: String? = nil) {
        let current = run
        setPhase(.listening)
        if let note { stateText = note }
        if typing {
            typed = ""
            return
        }
        Task {
            do {
                guard await Microphone.requestPermission() else {
                    throw AppError("KrackLoop needs microphone access. Allow it in the Settings app under KrackLoop, or choose typing in KrackLoop's Settings.")
                }
                guard current == run, phase == .listening else { return }
                try mic.start()
                chunks = []
                carried = ""
                startTake()
            } catch {
                if current == run { fail(error) { self.listen() } }
            }
        }
    }

    private func startTake() {
        heardAny = false
        lastVoice = Date()
        voiceSince = nil
        record()
        meterOn = true
    }

    private func record() {
        mic.startChunk()
        recording = true
        chunkStart = Date()
        heardInChunk = false
    }

    // Drives the orb, detects pauses (to cut chunks) and the end of the answer, and notices the
    // candidate carrying on after the answer was handed over.
    private func tick(_ input: Double) {
        guard meterOn, phase == .listening || phase == .transcribing || phase == .thinking else { return }
        let now = Date()
        let speaking = input > voiceLevel
        if phase != .listening {
            voiceSince = speaking ? (voiceSince ?? now) : nil
            if let since = voiceSince, now.timeIntervalSince(since) * 1000 > resumeMs { keepAnswering(run) }
            return
        }
        level = input
        if speaking {
            lastVoice = now
            heardInChunk = true
            heardAny = true
        }
        let silence = now.timeIntervalSince(lastVoice) * 1000
        // Keep metering after the hand-over, to notice the candidate carrying on.
        if heardAny && silence > endMs {
            doneAnswering()
        } else if heardInChunk && silence > pauseMs && now.timeIntervalSince(chunkStart) * 1000 > minChunkMs {
            addChunk(mic.startChunk())
            chunkStart = now
            heardInChunk = false
        }
    }

    /// The candidate went quiet (or sent a typed answer): hand the answer over, but keep the meter
    /// running in case they go on.
    func doneAnswering() {
        guard phase == .listening else { return }
        if typing {
            let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
            if !text.isEmpty { answer(text) }
            return
        }
        setPhase(.transcribing)
        let last = mic.finishChunk()
        recording = false
        if heardInChunk { addChunk(last) } else if let last { try? FileManager.default.removeItem(at: last) }
        collect()
    }

    // The candidate started talking again before the interviewer replied: take the answer back.
    private func keepAnswering(_ current: Int) {
        guard current == run, phase == .transcribing || phase == .thinking else { return }
        answerId += 1
        if phase == .thinking {
            lineTask?.cancel()
            lineTask = nil
            if let last = session?.turns.last, last.speaker == .candidate {
                session!.turns.removeLast()
                carried = last.text
            }
            chunks = []
        }
        // While transcribing, the chunks so far stay and the new speech joins them.
        setPhase(.listening)
        startTake()
        heardAny = true
    }

    private func collect() {
        let current = run
        answerId += 1
        let id = answerId
        setPhase(.transcribing)
        let pending = chunks
        Task {
            do {
                var said: [String] = []
                for chunk in pending { said.append(try await chunk.text.value) }
                guard current == run, id == answerId else { return }
                let text = ([carried] + said).filter { !$0.isEmpty }.joined(separator: " ").trimmingCharacters(in: .whitespaces)
                chunks = []
                carried = ""
                if text.isEmpty {
                    meterOn = false
                    // While coding, a "pause" is often just keyboard noise: keep listening without a fuss.
                    return listen(note: session?.setup.resolvedKind == .coding ? nil : "Sorry, I didn't catch that")
                }
                answer(text)
            } catch {
                guard current == run, id == answerId else { return }
                fail(error) {
                    for i in self.chunks.indices { self.chunks[i].text = self.transcribeTask(self.chunks[i].url) }
                    self.collect()
                }
            }
        }
    }

    private func answer(_ text: String) {
        // A snapshot of the whiteboard goes with each answer, so the interviewer sees what was drawn by then.
        // The same for the editor in a coding interview.
        let kind = session!.setup.resolvedKind
        let board = kind == .system ? describeBoard(session!.board) : nil
        let code = kind == .coding ? describeCode(session!.code) : nil
        session!.turns.append(Turn(speaker: .candidate, text: text, atMs: elapsed, board: board, code: code))
        line = ""
        typed = ""
        interviewerTurn()
    }

    private func releaseMic() {
        if let url = mic.finishChunk() { try? FileManager.default.removeItem(at: url) }
        recording = false
        chunks = []
        carried = ""
        meterOn = false
        level = 0
        mic.stop()
    }

    private func leave() {
        run += 1
        // finish() saves the board itself, and may have just removed the session: a late save would bring it back.
        boardSave?.cancel()
        voiceQueue.cancel()
        stopAudio()
        releaseMic()
        runClock(false)
        clockTimer?.invalidate()
        clockTimer = nil
        UIApplication.shared.isIdleTimerDisabled = false
    }

    private func finish() {
        leave()
        guard var s = session else { return }
        s.elapsedMs = elapsed
        s.endedAt = Date().timeIntervalSince1970 * 1000
        session = s
        Task {
            // Ended before answering anything: nothing worth keeping.
            if !s.turns.contains(where: { $0.speaker == .candidate }) {
                try? await SessionStore.shared.remove(s.id)
                onFinished?(nil)
                return
            }
            try? await SessionStore.shared.save(s)
            review(s)
        }
    }

    /// Writes the feedback. Also reached from the feedback screen, for an interview saved before it had any.
    func review(_ s: Session) {
        session = s
        run += 1
        let current = run
        line = ""
        setPhase(.reviewing)
        Task {
            do {
                // The final whiteboard (system design) or code (coding) is reviewed too.
                let kind = s.setup.resolvedKind
                let shared = kind == .system ? describeBoard(s.board) : kind == .coding ? describeCode(s.code) : nil
                let feedback = try await reviewInterview(s.setup, s.plan, s.turns, board: shared)
                guard current == run else { return }
                var done = s
                done.feedback = feedback
                session = done
                try? await SessionStore.shared.save(done)
                onFinished?(done)
            } catch {
                if current == run { fail(error) { self.review(s) } }
            }
        }
    }

    /// Whether ending now should be confirmed first (there are answers that would be reviewed).
    var answeredAny: Bool { session?.turns.contains { $0.speaker == .candidate } ?? false }

    func end() {
        guard phase != .reviewing else { return }
        // The interview is over and only its review failed: leave with the transcript, feedback can come later.
        if session?.endedAt != nil {
            run += 1
            onFinished?(session)
            return
        }
        finish()
    }

    /// Leaves without reviewing (the app is going away from the interview screen).
    func abandon() {
        if session?.endedAt == nil, let s = session {
            let snapshot = s
            Task { try? await SessionStore.shared.save(snapshot) }
        }
        leave()
    }
}
