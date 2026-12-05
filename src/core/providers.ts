import type { KeyName, LlmProvider, TtsProvider } from "./settings";

// Defaults for each provider. Shared by the main process and the Settings screen (which shows them
// as placeholders), so this file imports nothing at runtime.

export type ModelPreset = { name: string; url: string; key: KeyName | null; model: string };

// Everything but Anthropic and ChatGPT is called through the OpenAI chat completions API at `url`.
// ChatGPT signs in instead of using a key and is called through the Responses API at `url`.
export const MODEL_PRESETS: Record<LlmProvider, ModelPreset> = {
  anthropic: { name: "Anthropic", url: "", key: "anthropic", model: "claude-opus-5-5" },
  openai: { name: "OpenAI", url: "https://api.openai.com/v1", key: "openai", model: "gpt-4.1" },
  chatgpt: { name: "ChatGPT", url: "https://api.openai.com/v1", key: null, model: "gpt-6.1-sol" },
  gemini: { name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai", key: "gemini", model: "gemini-2.5-flash" },
  openrouter: { name: "OpenRouter", url: "https://openrouter.ai/api/v1", key: "openrouter", model: "openai/gpt-4.1" },
  groq: { name: "Groq", url: "https://api.groq.com/openai/v1", key: "groq", model: "llama-3.3-70b-versatile" },
  ollama: { name: "Ollama", url: "http://localhost:11434/v1", key: null, model: "llama3.1" },
};

// The voice used when Settings names none. Deepgram's voice is its model name.
export const DEFAULT_VOICES: Record<Exclude<TtsProvider, "system">, string> = {
  openai: "alloy",
  deepgram: "aura-2-thalia-en",
  elevenlabs: "21m00Tcm4TlvDq8ikWAM", // "Rachel", one of ElevenLabs' default voices.
  groq: "troy",
  cartesia: "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4",
};

export const KEY_NAMES: Record<KeyName, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  gemini: "Google Gemini",
  openrouter: "OpenRouter",
  groq: "Groq",
  deepgram: "Deepgram",
  elevenlabs: "ElevenLabs",
  cartesia: "Cartesia",
};
