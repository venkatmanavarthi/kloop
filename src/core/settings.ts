import { platform, type ChatGptStatus } from "./platform";

// Who plays the interviewer. "chatgpt" is the candidate's own ChatGPT plan, through Sign in with
// ChatGPT and the Responses API; everything else but Anthropic speaks the OpenAI chat completions API.
export type LlmProvider = "anthropic" | "openai" | "chatgpt" | "gemini" | "openrouter" | "groq" | "ollama";
export type SttProvider = "openai" | "deepgram" | "elevenlabs" | "groq" | "cartesia" | "typing";
export type TtsProvider = "openai" | "deepgram" | "elevenlabs" | "groq" | "cartesia" | "system";
export type KeyName = "anthropic" | "openai" | "gemini" | "openrouter" | "groq" | "deepgram" | "elevenlabs" | "cartesia";

export type Settings = {
  llm: LlmProvider;
  // Per-provider overrides; an empty or missing entry means the provider's default.
  models: Partial<Record<LlmProvider, string>>;
  voices: Partial<Record<TtsProvider, string>>;
  ollamaUrl: string;
  stt: SttProvider;
  tts: TtsProvider;
};
// What the page sees: which keys exist, never the keys themselves.
export type SettingsView = Settings & { keys: Record<KeyName, "saved" | "environment" | "missing">; chatgpt: ChatGptStatus | null };

const DEFAULTS: Settings = { llm: "anthropic", models: {}, voices: {}, ollamaUrl: "", stt: "openai", tts: "openai" };
const LLMS: LlmProvider[] = ["anthropic", "openai", "chatgpt", "gemini", "openrouter", "groq", "ollama"];
const STTS: SttProvider[] = ["openai", "deepgram", "elevenlabs", "groq", "cartesia", "typing"];
const TTSS: TtsProvider[] = ["openai", "deepgram", "elevenlabs", "groq", "cartesia", "system"];
export const KEY_ENV: Record<KeyName, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  gemini: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  groq: "GROQ_API_KEY",
  deepgram: "DEEPGRAM_API_KEY",
  elevenlabs: "ELEVENLABS_API_KEY",
  cartesia: "CARTESIA_API_KEY",
};
const KEY_LIST = Object.keys(KEY_ENV) as KeyName[];

const FILE = "settings.json";

export async function loadSettings(): Promise<Settings> {
  try {
    const text = await platform().read(FILE);
    return text ? { ...DEFAULTS, ...JSON.parse(text) } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

export const getKey = (name: KeyName) => platform().getKey(name);

export async function settingsView(): Promise<SettingsView> {
  const states = await Promise.all(KEY_LIST.map((name) => platform().keyState(name)));
  const keys = Object.fromEntries(KEY_LIST.map((name, i) => [name, states[i]])) as SettingsView["keys"];
  // null where the platform has no ChatGPT sign-in.
  const chatgpt = (await platform().chatgpt?.status()) ?? null;
  return { ...(await loadSettings()), keys, chatgpt };
}

export async function saveSettings(next: Partial<Settings>): Promise<SettingsView> {
  const current = await loadSettings();
  const pick = <T>(value: T | undefined, allowed: T[], fallback: T) => (value !== undefined && allowed.includes(value) ? value : fallback);
  const trimmed = (record: Record<string, string | undefined>) =>
    Object.fromEntries(Object.entries(record).map(([k, v]) => [k, v?.trim()]).filter(([, v]) => v));
  await platform().write(
    FILE,
    JSON.stringify({
      llm: pick(next.llm, LLMS, current.llm),
      stt: pick(next.stt, STTS, current.stt),
      tts: pick(next.tts, TTSS, current.tts),
      models: trimmed({ ...current.models, ...next.models }),
      voices: trimmed({ ...current.voices, ...next.voices }),
      ollamaUrl: (next.ollamaUrl ?? current.ollamaUrl).trim(),
    } satisfies Settings),
  );
  return settingsView();
}

// An empty value removes the saved key.
export async function saveKey(name: KeyName, value: string): Promise<SettingsView> {
  if (!KEY_LIST.includes(name)) throw new Error(`Unknown key: ${name}`);
  await platform().setKey(name, value.trim());
  return settingsView();
}
