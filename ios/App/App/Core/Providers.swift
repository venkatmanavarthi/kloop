import Foundation

// Defaults and names for each provider, used by the model and speech code and by the Settings and
// setup screens (which show them as placeholders).

struct ModelPreset {
    let name: String
    let url: String
    let key: KeyName?
    let model: String
}

// Everything but Anthropic is called through the OpenAI chat completions API at `url`.
let modelPresets: [LlmProvider: ModelPreset] = [
    .anthropic: ModelPreset(name: "Anthropic", url: "https://api.anthropic.com/v1", key: .anthropic, model: "claude-opus-5-5"),
    .openai: ModelPreset(name: "OpenAI", url: "https://api.openai.com/v1", key: .openai, model: "gpt-4.1"),
    .gemini: ModelPreset(name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai", key: .gemini, model: "gemini-2.5-flash"),
    .openrouter: ModelPreset(name: "OpenRouter", url: "https://openrouter.ai/api/v1", key: .openrouter, model: "openai/gpt-4.1"),
    .groq: ModelPreset(name: "Groq", url: "https://api.groq.com/openai/v1", key: .groq, model: "llama-3.3-70b-versatile"),
    .ollama: ModelPreset(name: "Ollama", url: "http://localhost:11434/v1", key: nil, model: "llama3.1"),
]

func preset(_ provider: LlmProvider) -> ModelPreset { modelPresets[provider]! }

// The voice used when Settings names none. Deepgram's voice is its model name.
func defaultVoice(_ provider: TtsProvider) -> String {
    switch provider {
    case .openai: return "alloy"
    case .deepgram: return "aura-2-thalia-en"
    case .elevenlabs: return "21m00Tcm4TlvDq8ikWAM" // "Rachel", one of ElevenLabs' default voices.
    case .groq: return "troy"
    case .cartesia: return "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4"
    case .system: return ""
    }
}

extension KeyName {
    var displayName: String {
        switch self {
        case .anthropic: return "Anthropic"
        case .openai: return "OpenAI"
        case .gemini: return "Google Gemini"
        case .openrouter: return "OpenRouter"
        case .groq: return "Groq"
        case .deepgram: return "Deepgram"
        case .elevenlabs: return "ElevenLabs"
        case .cartesia: return "Cartesia"
        }
    }

    var placeholder: String {
        switch self {
        case .anthropic: return "sk-ant-…"
        case .openai: return "sk-…"
        case .gemini: return "From Google AI Studio"
        case .openrouter: return "sk-or-…"
        case .groq: return "gsk_…"
        case .deepgram: return "Paste your Deepgram key"
        case .elevenlabs: return "sk_…"
        case .cartesia: return "sk_car_…"
        }
    }

    // Where to make one. Plain text: a link would leave the app.
    var whereToGet: String {
        switch self {
        case .anthropic: return "console.anthropic.com → API keys"
        case .openai: return "platform.openai.com → API keys"
        case .gemini: return "aistudio.google.com → Get API key"
        case .openrouter: return "openrouter.ai → Keys"
        case .groq: return "console.groq.com → API keys"
        case .deepgram: return "console.deepgram.com → API keys"
        case .elevenlabs: return "elevenlabs.io → Developers → API keys"
        case .cartesia: return "play.cartesia.ai → API keys"
        }
    }
}

extension LlmProvider {
    var menuName: String {
        switch self {
        case .anthropic: return "Anthropic (Claude)"
        case .ollama: return "Ollama (local, free)"
        default: return preset(self).name
        }
    }
}

extension TtsProvider {
    var menuName: String { self == .system ? "System voice (free, offline)" : KeyName(rawValue: rawValue)!.displayName }
}

extension SttProvider {
    var menuName: String { self == .typing ? "Don't, I'll type my answers" : KeyName(rawValue: rawValue)!.displayName }
}

/// The keys the chosen providers need (Ollama runs locally and needs none).
func neededKeys(llm: LlmProvider, tts: TtsProvider, stt: SttProvider) -> Set<KeyName> {
    var needed = Set<KeyName>()
    if let key = preset(llm).key { needed.insert(key) }
    if let key = KeyName(rawValue: tts.rawValue), tts != .system { needed.insert(key) }
    if let key = KeyName(rawValue: stt.rawValue), stt != .typing { needed.insert(key) }
    return needed
}

/// The first key the current settings need but don't have, by its display name.
func missingKey(_ settings: Settings) -> String? {
    for name in KeyName.allCases where neededKeys(llm: settings.llm, tts: settings.tts, stt: settings.stt).contains(name) {
        if SettingsStore.keyState(name) == .missing { return name.displayName }
    }
    return nil
}

// MARK: - JSON with ordered keys

// Request bodies are built with their keys in a fixed order, so the same request is always the same
// bytes (and a schema's properties keep the order the model should write them in).
indirect enum JSON {
    case string(String)
    case number(Double)
    case bool(Bool)
    case null
    case array([JSON])
    case object([(String, JSON)])
    /// Already-serialized JSON, inserted as is.
    case raw(String)

    var serialized: String {
        switch self {
        case .string(let s): return JSON.quote(s)
        case .number(let n): return n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : String(n)
        case .bool(let b): return b ? "true" : "false"
        case .null: return "null"
        case .array(let items): return "[" + items.map(\.serialized).joined(separator: ",") + "]"
        case .object(let pairs): return "{" + pairs.map { JSON.quote($0.0) + ":" + $0.1.serialized }.joined(separator: ",") + "}"
        case .raw(let text): return text
        }
    }

    var data: Data { Data(serialized.utf8) }

    static func quote(_ s: String) -> String {
        var out = "\""
        for scalar in s.unicodeScalars {
            switch scalar {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            case "\u{08}": out += "\\b"
            case "\u{0C}": out += "\\f"
            default:
                if scalar.value < 0x20 { out += String(format: "\\u%04x", scalar.value) } else { out.unicodeScalars.append(scalar) }
            }
        }
        return out + "\""
    }
}
