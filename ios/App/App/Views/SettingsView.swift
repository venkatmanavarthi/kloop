import SwiftUI

// Pick who plays the interviewer and how it sounds, and add the keys. Models and voices are kept per
// provider, so switching provider and back doesn't lose a choice.

struct SettingsView: View {
    @EnvironmentObject var model: AppModel
    let notice: String?

    @State private var settings = SettingsStore.load()
    @State private var keys: [KeyName: String] = [:]
    @State private var states: [KeyName: KeyState] = [:]
    @State private var error: String?
    @State private var saved = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Button("Done") { model.home() }.font(.system(size: 15, weight: .medium)).foregroundColor(Theme.muted)
                Text("Settings").font(.system(size: 30, weight: .bold))
                Text("Pick who plays the interviewer and how it sounds. Keys are kept in this device's keychain and only sent to their own provider.")
                    .font(.system(size: 15)).foregroundColor(Theme.muted)

                if let notice { ErrorText(text: notice) }

                Card {
                    Label_(text: "Interviewer")
                    row("Model provider") {
                        picker($settings.llm, LlmProvider.allCases) { $0.menuName }
                    }
                    row("Model", optional: true) {
                        Field(placeholder: preset(settings.llm).model, text: binding(\.models, settings.llm.rawValue))
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                    if settings.llm == .ollama {
                        row("Ollama URL", optional: true) {
                            Field(placeholder: "http://192.168.1.20:11434/v1", text: $settings.ollamaUrl, keyboard: .URL)
                        }
                    }
                }

                Card {
                    Label_(text: "Voice")
                    row("Interviewer's voice") {
                        picker($settings.tts, [.openai, .elevenlabs, .cartesia, .deepgram, .groq, .system]) { $0.menuName }
                    }
                    if settings.tts != .system {
                        row("Voice", optional: true) {
                            Field(placeholder: defaultVoice(settings.tts), text: binding(\.voices, settings.tts.rawValue))
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                        }
                    }
                    row("Transcribe your answers with") {
                        picker($settings.stt, [.openai, .deepgram, .elevenlabs, .cartesia, .groq, .typing]) { $0.menuName }
                    }
                }

                Card {
                    Label_(text: "API keys")
                    Text("Keys marked \"in use\" are the ones your choices above need.").font(.system(size: 13)).foregroundColor(Theme.muted)
                    let needed = neededKeys(llm: settings.llm, tts: settings.tts, stt: settings.stt)
                    ForEach(KeyName.allCases) { name in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 8) {
                                Text(name.displayName).font(.system(size: 14, weight: .medium))
                                if needed.contains(name) { tag("in use", Theme.info) }
                                if states[name] == .saved { tag("saved", Theme.good) }
                            }
                            Field(placeholder: states[name] == .saved ? "Saved. Paste a new key to replace it" : name.placeholder,
                                  text: Binding(get: { keys[name] ?? "" }, set: { keys[name] = $0 }), secure: true)
                        }
                        .opacity(needed.contains(name) || states[name] == .saved ? 1 : 0.7)
                    }
                }

                if let error { ErrorText(text: error) }
                HStack(spacing: 12) {
                    Button("Save", action: save).buttonStyle(PrimaryButtonStyle())
                    if saved { Text("Saved").font(.system(size: 14, weight: .medium)).foregroundColor(Theme.good) }
                }
            }
            .padding(20)
            .frame(maxWidth: 720)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .onAppear(perform: refresh)
        .onChange(of: settings) { _ in saved = false }
    }

    private func refresh() {
        states = Dictionary(uniqueKeysWithValues: KeyName.allCases.map { ($0, SettingsStore.keyState($0)) })
    }

    private func binding(_ path: WritableKeyPath<Settings, [String: String]>, _ key: String) -> Binding<String> {
        Binding(get: { settings[keyPath: path][key] ?? "" }, set: { settings[keyPath: path][key] = $0 })
    }

    private func tag(_ text: String, _ tone: Color) -> some View {
        Text(text).font(.system(size: 11, weight: .medium)).foregroundColor(tone)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(Capsule().fill(tone.opacity(0.12)))
    }

    private func row<Content: View>(_ label: String, optional: Bool = false, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(label).font(.system(size: 14, weight: .medium)).foregroundColor(Theme.muted)
                if optional { Text("optional").font(.system(size: 12)).italic().foregroundColor(Theme.dim) }
            }
            content()
        }
    }

    private func picker<T: Hashable & Identifiable>(_ selection: Binding<T>, _ options: [T], name: @escaping (T) -> String) -> some View {
        Menu {
            Picker("", selection: selection) {
                ForEach(options) { Text(name($0)).tag($0) }
            }
        } label: {
            HStack {
                Text(name(selection.wrappedValue)).foregroundColor(Theme.fg)
                Spacer()
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 12)).foregroundColor(Theme.muted)
            }
            .font(.system(size: 16))
            .padding(12)
            .background(RoundedRectangle(cornerRadius: 10).fill(Theme.surface))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.line))
        }
    }

    private func save() {
        error = nil
        do {
            let url = settings.ollamaUrl.trimmingCharacters(in: .whitespacesAndNewlines)
            if !url.isEmpty && url.range(of: #"^https?://"#, options: [.regularExpression, .caseInsensitive]) == nil {
                throw AppError("Start the Ollama address with http:// or https://.")
            }
            try SettingsStore.save(settings)
            for (name, value) in keys {
                let key = value.trimmingCharacters(in: .whitespacesAndNewlines)
                if !key.isEmpty { try Keychain.set(name, key) }
            }
            keys = [:]
            settings = SettingsStore.load()
            refresh()
            saved = true
        } catch {
            self.error = message(of: error)
        }
    }
}
