import { app, ipcMain, safeStorage } from "electron";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Who plays the interviewer. Everything but Anthropic speaks the OpenAI chat completions API.
export type LlmProvider = "anthropic" | "openai" | "gemini" | "openrouter" | "groq" | "ollama";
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
// What the renderer sees: which keys exist, never the keys themselves.
export type SettingsView = Settings & { keys: Record<KeyName, "saved" | "environment" | "missing"> };

const DEFAULTS: Settings = { llm: "anthropic", models: {}, voices: {}, ollamaUrl: "", stt: "openai", tts: "openai" };
const LLMS: LlmProvider[] = ["anthropic", "openai", "gemini", "openrouter", "groq", "ollama"];
const STTS: SttProvider[] = ["openai", "deepgram", "elevenlabs", "groq", "cartesia", "typing"];
const TTSS: TtsProvider[] = ["openai", "deepgram", "elevenlabs", "groq", "cartesia", "system"];
const ENV: Record<KeyName, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  gemini: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  groq: "GROQ_API_KEY",
  deepgram: "DEEPGRAM_API_KEY",
  elevenlabs: "ELEVENLABS_API_KEY",
  cartesia: "CARTESIA_API_KEY",
};
const KEY_NAMES = Object.keys(ENV) as KeyName[];

const settingsFile = () => join(app.getPath("userData"), "settings.json");
// API keys are encrypted with the OS keychain (safeStorage) before they touch disk.
const keysFile = () => join(app.getPath("userData"), "keys.json");

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return { ...fallback, ...JSON.parse(await readFile(path, "utf8")) };
  } catch {
    return fallback;
  }
}

async function writeJson(path: string, value: unknown) {
  await writeFile(`${path}.tmp`, JSON.stringify(value));
  await rename(`${path}.tmp`, path);
}

export const loadSettings = () => readJson<Settings>(settingsFile(), DEFAULTS);

async function storedKeys(): Promise<Partial<Record<KeyName, string>>> {
  return readJson(keysFile(), {});
}

// A saved key wins over the environment, so a user can override a shell variable.
export async function getKey(name: KeyName): Promise<string | null> {
  const saved = (await storedKeys())[name];
  if (saved && safeStorage.isEncryptionAvailable()) {
    try {
      return safeStorage.decryptString(Buffer.from(saved, "base64"));
    } catch {
      // Encrypted on another machine or user account: fall through to the environment.
    }
  }
  return process.env[ENV[name]] || null;
}

async function view(): Promise<SettingsView> {
  const saved = await storedKeys();
  const keys = Object.fromEntries(
    KEY_NAMES.map((name) => [name, saved[name] ? "saved" : process.env[ENV[name]] ? "environment" : "missing"]),
  ) as SettingsView["keys"];
  return { ...(await loadSettings()), keys };
}

export function registerSettings() {
  ipcMain.handle("settings:get", view);

  ipcMain.handle("settings:set", async (_e, next: Partial<Settings>) => {
    const current = await loadSettings();
    const pick = <T>(value: T | undefined, allowed: T[], fallback: T) => (value !== undefined && allowed.includes(value) ? value : fallback);
    const trimmed = (record: Record<string, string | undefined>) =>
      Object.fromEntries(Object.entries(record).map(([k, v]) => [k, v?.trim()]).filter(([, v]) => v));
    await writeJson(settingsFile(), {
      llm: pick(next.llm, LLMS, current.llm),
      stt: pick(next.stt, STTS, current.stt),
      tts: pick(next.tts, TTSS, current.tts),
      models: trimmed({ ...current.models, ...next.models }),
      voices: trimmed({ ...current.voices, ...next.voices }),
      ollamaUrl: (next.ollamaUrl ?? current.ollamaUrl).trim(),
    } satisfies Settings);
    return view();
  });

  // An empty value removes the saved key.
  ipcMain.handle("settings:set-key", async (_e, name: KeyName, value: string) => {
    if (!KEY_NAMES.includes(name)) throw new Error(`Unknown key: ${name}`);
    const keys = await storedKeys();
    const trimmed = value.trim();
    if (!trimmed) delete keys[name];
    else {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("This system can't store keys securely.");
      keys[name] = safeStorage.encryptString(trimmed).toString("base64");
    }
    await writeJson(keysFile(), keys);
    return view();
  });
}
