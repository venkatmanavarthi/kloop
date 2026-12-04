import Foundation

// Speech-to-text and text-to-speech, each with interchangeable providers. Model and voice names live
// here so a provider can be retuned in one place (keep them in step with src/core/speech.ts).

struct AudioClip {
    let data: Data
    let mime: String
}

enum Speech {
    private enum Models {
        static let openai = (stt: "gpt-4o-transcribe", tts: "gpt-4o-mini-tts")
        static let deepgramStt = "nova-3"
        static let elevenlabs = (stt: "scribe_v1", tts: "eleven_flash_v2_5")
        static let groq = (stt: "whisper-large-v3-turbo", tts: "canopylabs/orpheus-v1-english")
        static let cartesia = (stt: "ink-whisper", tts: "sonic-3.6", version: "2026-08-14")
    }

    private static func requireKey(_ name: KeyName) throws -> String {
        guard let key = Keychain.get(name) else { throw AppError("Add your \(name.displayName) API key in Settings.") }
        return key
    }

    private static func send(_ request: URLRequest, _ provider: KeyName) async throws -> Data {
        let (data, response) = try await HTTP.session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if (200..<300).contains(status) { return data }
        if status == 401 || status == 403 { throw AppError("\(provider.displayName) rejected the API key. Check it in Settings.") }
        if status == 429 { throw AppError("\(provider.displayName) is rate limiting requests. Try again in a moment.") }
        let detail = String(String(decoding: data, as: UTF8.self).prefix(200))
        throw AppError("\(provider.displayName) error \(status)\(detail.isEmpty ? "" : ": \(detail)")")
    }

    private static func multipart(_ audio: AudioClip, filename: String, fields: [(String, String)]) -> (body: Data, type: String) {
        let boundary = "----KrackLoop\(UUID().uuidString)"
        var body = Data()
        func add(_ s: String) { body.append(Data(s.utf8)) }
        add("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(filename)\"\r\nContent-Type: \(audio.mime)\r\n\r\n")
        body.append(audio.data)
        add("\r\n")
        for (name, value) in fields {
            add("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n")
        }
        add("--\(boundary)--\r\n")
        return (body, "multipart/form-data; boundary=\(boundary)")
    }

    private struct TextResult: Decodable { let text: String? }
    private struct DeepgramResult: Decodable {
        struct Results: Decodable { let channels: [Channel]? }
        struct Channel: Decodable { let alternatives: [Alternative]? }
        struct Alternative: Decodable { let transcript: String? }
        let results: Results?
    }

    static func transcribe(_ audio: AudioClip) async throws -> String {
        let stt = SettingsStore.load().stt
        let filename = "answer.\(audio.mime.contains("wav") ? "wav" : "m4a")"
        func form(_ url: String, _ provider: KeyName, auth: [String: String], model: (String, String)) async throws -> String {
            let (body, type) = multipart(audio, filename: filename, fields: [model])
            let data = try await send(HTTP.post(URL(string: url)!, headers: auth.merging(["Content-Type": type]) { $1 }, body: body), provider)
            return (try? JSONDecoder().decode(TextResult.self, from: data))?.text ?? ""
        }
        let text: String
        switch stt {
        case .typing:
            throw AppError("Speech-to-text is off. Type your answer instead.")
        case .openai:
            text = try await form("https://api.openai.com/v1/audio/transcriptions", .openai,
                                  auth: ["Authorization": "Bearer \(try requireKey(.openai))"], model: ("model", Models.openai.stt))
        case .deepgram:
            let url = URL(string: "https://api.deepgram.com/v1/listen?model=\(Models.deepgramStt)&smart_format=true")!
            let data = try await send(HTTP.post(url, headers: ["Authorization": "Token \(try requireKey(.deepgram))", "Content-Type": audio.mime], body: audio.data), .deepgram)
            text = (try? JSONDecoder().decode(DeepgramResult.self, from: data))?.results?.channels?.first?.alternatives?.first?.transcript ?? ""
        case .elevenlabs:
            text = try await form("https://api.elevenlabs.io/v1/speech-to-text", .elevenlabs,
                                  auth: ["xi-api-key": try requireKey(.elevenlabs)], model: ("model_id", Models.elevenlabs.stt))
        case .groq:
            text = try await form("https://api.groq.com/openai/v1/audio/transcriptions", .groq,
                                  auth: ["Authorization": "Bearer \(try requireKey(.groq))"], model: ("model", Models.groq.stt))
        case .cartesia:
            text = try await form("https://api.cartesia.ai/stt", .cartesia,
                                  auth: ["Authorization": "Bearer \(try requireKey(.cartesia))", "Cartesia-Version": Models.cartesia.version],
                                  model: ("model", Models.cartesia.stt))
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// nil for the system voice: the app speaks with AVSpeechSynthesizer itself.
    static func speak(_ text: String) async throws -> AudioClip? {
        let settings = SettingsStore.load()
        let tts = settings.tts
        let voice = settings.voice(for: tts) ?? defaultVoice(tts)
        func json(_ url: String, _ provider: KeyName, auth: [String: String], body: JSON, mime: String = "audio/mpeg") async throws -> AudioClip {
            let request = HTTP.post(URL(string: url)!, headers: auth.merging(["Content-Type": "application/json"]) { $1 }, body: body.data)
            return AudioClip(data: try await send(request, provider), mime: mime)
        }
        let encoded = voice.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?&="))) ?? voice
        switch tts {
        case .system:
            return nil
        case .openai:
            return try await json("https://api.openai.com/v1/audio/speech", .openai, auth: ["Authorization": "Bearer \(try requireKey(.openai))"],
                                  body: .object([("model", .string(Models.openai.tts)), ("voice", .string(voice)), ("input", .string(text)), ("response_format", .string("mp3"))]))
        case .deepgram:
            return try await json("https://api.deepgram.com/v1/speak?model=\(encoded)", .deepgram, auth: ["Authorization": "Token \(try requireKey(.deepgram))"],
                                  body: .object([("text", .string(text))]))
        case .elevenlabs:
            return try await json("https://api.elevenlabs.io/v1/text-to-speech/\(encoded)?output_format=mp3_44100_128", .elevenlabs,
                                  auth: ["xi-api-key": try requireKey(.elevenlabs)],
                                  body: .object([("text", .string(text)), ("model_id", .string(Models.elevenlabs.tts))]))
        case .groq:
            return try await json("https://api.groq.com/openai/v1/audio/speech", .groq, auth: ["Authorization": "Bearer \(try requireKey(.groq))"],
                                  body: .object([("model", .string(Models.groq.tts)), ("voice", .string(voice)), ("input", .string(text)), ("response_format", .string("wav"))]),
                                  mime: "audio/wav")
        case .cartesia:
            return try await json("https://api.cartesia.ai/tts/bytes", .cartesia,
                                  auth: ["Authorization": "Bearer \(try requireKey(.cartesia))", "Cartesia-Version": Models.cartesia.version],
                                  body: .object([
                                      ("model_id", .string(Models.cartesia.tts)),
                                      ("transcript", .string(text)),
                                      ("voice", .object([("id", .string(voice))])),
                                      ("output_format", .object([("container", .string("mp3")), ("sample_rate", .number(44100)), ("bit_rate", .number(128000))])),
                                      ("language", .string("en")),
                                  ]))
        }
    }
}
