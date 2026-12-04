import AVFoundation
import SwiftUI

// The first-run steps: pick who plays the interviewer, add its key, pick how the interview sounds (and
// that provider's key), then allow the microphone. Everything chosen here is an ordinary setting, so it
// can all be changed later in Settings.

enum SetupStep: String, CaseIterable { case welcome, interviewer, key, voice, mic }

private struct Choice<T> {
    let value: T
    let name: String
    let text: String
}

private let interviewers: [Choice<LlmProvider>] = [
    Choice(value: .anthropic, name: "Anthropic (Claude)", text: "The default. Thoughtful follow-ups and detailed feedback."),
    Choice(value: .openai, name: "OpenAI", text: "GPT models. One key can also cover voice."),
    Choice(value: .gemini, name: "Google Gemini", text: "Fast, with a free tier in Google AI Studio."),
    Choice(value: .openrouter, name: "OpenRouter", text: "One key for hundreds of models."),
    Choice(value: .groq, name: "Groq", text: "Very fast open models."),
    Choice(value: .ollama, name: "Ollama", text: "A free model running on your own computer."),
]

// Each voice provider also transcribes, so one choice sets both. "typing" is the free option.
private let voices: [Choice<SttProvider>] = [
    Choice(value: .openai, name: "OpenAI", text: "Natural voice and accurate transcription."),
    Choice(value: .elevenlabs, name: "ElevenLabs", text: "The most lifelike voices."),
    Choice(value: .cartesia, name: "Cartesia", text: "Very low latency, so replies start quickly."),
    Choice(value: .deepgram, name: "Deepgram", text: "Fast transcription and a clear voice."),
    Choice(value: .groq, name: "Groq", text: "Quick Whisper transcription."),
    Choice(value: .typing, name: "Type my answers", text: "Free. Your device's voice reads the questions."),
]

struct OnboardingView: View {
    @EnvironmentObject var model: AppModel
    @State private var step: SetupStep
    @State private var settings = SettingsStore.load()
    @State private var input = ""
    @State private var error: String?
    @State private var mic: (state: MicState, text: String) = (.off, "Not allowed yet")
    @State private var micAsked = false

    private enum MicState { case off, wait, on }

    init() {
        _step = State(initialValue: OnboardingStore.load().step.flatMap(SetupStep.init(rawValue:)) ?? .welcome)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("KrackLoop").font(.system(size: 19, weight: .bold)).kerning(-0.3)
                Spacer()
                HStack(spacing: 6) {
                    ForEach(SetupStep.allCases, id: \.self) { s in
                        Capsule().fill(s == step ? Color.white : index(s) < index(step) ? Theme.muted : Theme.line)
                            .frame(width: s == step ? 18 : 6, height: 6)
                    }
                }
                .accessibilityHidden(true)
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 16)

            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        content(proxy)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(24)
                    .frame(maxWidth: 560)
                    .frame(maxWidth: .infinity)
                    .id(step)
                    .transition(.opacity)
                }
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .animation(.easeOut(duration: 0.25), value: step)
    }

    private func index(_ s: SetupStep) -> Int { SetupStep.allCases.firstIndex(of: s)! }

    private func go(_ next: SetupStep?) {
        error = nil
        input = ""
        settings = SettingsStore.load()
        guard let next else { return model.finishOnboarding() }
        OnboardingStore.save(step: next.rawValue, completed: false)
        step = next
    }

    private func advance() {
        let all = SetupStep.allCases
        let i = index(step)
        go(i + 1 < all.count ? all[i + 1] : nil)
    }

    private func update(_ change: (inout Settings) -> Void) {
        change(&settings)
        try? SettingsStore.save(settings)
    }

    @ViewBuilder private func content(_ proxy: ScrollViewProxy) -> some View {
        switch step {
        case .welcome:
            header("Welcome", "Practise interviews out loud",
                   "An AI interviewer asks the questions, listens to your answers and tells you honestly what to work on. Three quick choices and you're ready.")
            Button("Get started", action: advance).buttonStyle(PrimaryButtonStyle(large: true))

        case .interviewer:
            header("Interviewer", "Who plays the interviewer?", "You use your own API key, so you only pay the provider for what you use.")
            choices(interviewers, selected: settings.llm) { llm in update { $0.llm = llm } }
            Button("Continue", action: advance).buttonStyle(PrimaryButtonStyle())

        case .key:
            keyStep

        case .voice:
            let speech = settings.stt
            let key = KeyName(rawValue: speech.rawValue)
            let needed = key != nil && SettingsStore.keyState(key!) == .missing
            header("Voice", "How should it sound?", "The interviewer speaks its questions and your spoken answers are transcribed. Or keep it free and type.")
            choices(voices, selected: speech) { value in
                input = ""
                error = nil
                update { s in
                    s.stt = value
                    s.tts = value == .typing ? .system : TtsProvider(rawValue: value.rawValue)!
                }
                // On a phone the key field opens below the list: bring it into view.
                withAnimation { proxy.scrollTo("voice-key", anchor: .center) }
            }
            if let key, needed {
                VStack(alignment: .leading, spacing: 8) {
                    Label_(text: "\(key.displayName) API key")
                    Field(placeholder: key.placeholder, text: $input, secure: true)
                    Text("Make one at \(key.whereToGet). You can also add it later in Settings.").font(.system(size: 13)).foregroundColor(Theme.muted)
                }
                .id("voice-key")
            }
            if let error { ErrorText(text: error) }
            Button("Continue") {
                do {
                    let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
                    if let key, !value.isEmpty { try Keychain.set(key, value) }
                    advance()
                } catch {
                    self.error = message(of: error)
                }
            }
            .buttonStyle(PrimaryButtonStyle())

        case .mic:
            micStep
        }
    }

    @ViewBuilder private var keyStep: some View {
        let p = preset(settings.llm)
        if let key = p.key {
            let saved = SettingsStore.keyState(key) == .saved
            header("API key", "Add your \(key.displayName) key", "It's kept in this device's keychain and only ever sent to \(key.displayName).")
            VStack(alignment: .leading, spacing: 8) {
                Label_(text: "\(key.displayName) API key")
                Field(placeholder: saved ? "Saved. Paste a new key to replace it" : key.placeholder, text: $input, secure: true)
                    .onSubmit { saveKey() }
                Text("Make one at \(key.whereToGet).").font(.system(size: 13)).foregroundColor(Theme.muted)
            }
            if let error { ErrorText(text: error) }
            HStack(spacing: 12) {
                Button(saved && input.isEmpty ? "Continue" : "Save and continue", action: saveKey).buttonStyle(PrimaryButtonStyle())
                Button("Skip for now", action: advance).buttonStyle(GhostButtonStyle())
            }
        } else {
            // Ollama: no key, but "localhost" is the phone itself, so it needs the computer's address.
            header("API key", "Where is Ollama running?",
                   "Ollama runs on your computer, so the app needs that computer's address on your Wi-Fi. Start Ollama with OLLAMA_HOST=0.0.0.0 so it accepts connections from your phone.")
            VStack(alignment: .leading, spacing: 8) {
                Label_(text: "Ollama URL")
                Field(placeholder: "http://192.168.1.20:11434/v1", text: $input, keyboard: .URL)
                    .onAppear { if input.isEmpty { input = settings.ollamaUrl } }
                    .onSubmit { saveKey() }
                Text("Find your computer's address in its Wi-Fi settings.").font(.system(size: 13)).foregroundColor(Theme.muted)
            }
            if let error { ErrorText(text: error) }
            HStack(spacing: 12) {
                Button("Save and continue", action: saveKey).buttonStyle(PrimaryButtonStyle())
                Button("Skip for now", action: advance).buttonStyle(GhostButtonStyle())
            }
        }
    }

    private func saveKey() {
        error = nil
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            if let key = preset(settings.llm).key {
                if !value.isEmpty { try Keychain.set(key, value) }
                else if SettingsStore.keyState(key) != .saved {
                    throw AppError("Paste your \(key.displayName) key, or skip and add it later in Settings.")
                }
            } else {
                if !value.isEmpty && value.range(of: #"^https?://"#, options: [.regularExpression, .caseInsensitive]) == nil {
                    throw AppError("Start the address with http:// or https://.")
                }
                update { $0.ollamaUrl = value }
            }
            advance()
        } catch {
            self.error = message(of: error)
        }
    }

    @ViewBuilder private var micStep: some View {
        let typing = settings.stt == .typing
        // Typing needs no microphone: this step just says it's done.
        header("Microphone", typing ? "You're all set" : "Let KrackLoop hear your answers",
               typing ? "Pick a kind of interview to start. Everything you chose is in Settings if you want to change it."
                      : "It only listens while an interview is running, and your audio goes only to the transcription provider you picked.")
        if !typing {
            HStack(spacing: 8) {
                Circle().fill(mic.state == .on ? Theme.good : mic.state == .wait ? Theme.warn : Theme.dim).frame(width: 8, height: 8)
                Text(mic.text).font(.system(size: 14, weight: .medium)).foregroundColor(Theme.muted)
            }
        }
        if typing || micAsked {
            Button("Start practising") { go(nil) }.buttonStyle(PrimaryButtonStyle(large: true))
            if mic.state == .off && micAsked {
                Text("Turn it on any time in the Settings app under KrackLoop, or choose to type your answers in KrackLoop's Settings.")
                    .font(.system(size: 13)).foregroundColor(Theme.muted)
            }
        } else {
            HStack(spacing: 12) {
                Button("Allow microphone") {
                    mic = (.wait, "Waiting for your answer…")
                    Task {
                        // Asking once here means the first interview starts without a system prompt in the way.
                        let granted = await Microphone.requestPermission()
                        mic = granted ? (.on, "Microphone is on") : (.off, "Microphone is off")
                        micAsked = true
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                Button("Skip for now") { go(nil) }.buttonStyle(GhostButtonStyle())
            }
        }
    }

    private func header(_ eyebrow: String, _ title: String, _ lede: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label_(text: eyebrow)
            Text(title).font(.system(size: 30, weight: .bold)).fixedSize(horizontal: false, vertical: true)
            Text(lede).font(.system(size: 16)).foregroundColor(Theme.muted).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func choices<T: Equatable>(_ list: [Choice<T>], selected: T, onPick: @escaping (T) -> Void) -> some View {
        VStack(spacing: 8) {
            ForEach(Array(list.enumerated()), id: \.offset) { _, choice in
                let on = choice.value == selected
                Button { onPick(choice.value) } label: {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(choice.name).font(.system(size: 16, weight: .semibold)).foregroundColor(Theme.fg)
                            Text(choice.text).font(.system(size: 14)).foregroundColor(Theme.muted).multilineTextAlignment(.leading)
                        }
                        Spacer()
                        Image(systemName: on ? "checkmark.circle.fill" : "circle").foregroundColor(on ? .white : Theme.dim)
                    }
                    .padding(14)
                    .background(RoundedRectangle(cornerRadius: 12).fill(on ? Color(hex: "#ffffff0f") : Theme.surface))
                    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(on ? Color(hex: "#ffffff52") : Theme.line))
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? [.isSelected] : [])
            }
        }
    }
}
