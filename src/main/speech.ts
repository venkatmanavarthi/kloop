import { ipcMain } from "electron";
import { DEFAULT_VOICES, KEY_NAMES } from "./providers";
import { getKey, loadSettings, type KeyName, type SttProvider, type TtsProvider } from "./settings";

// Speech-to-text and text-to-speech, each with interchangeable providers.
// Calls run in the main process so API keys never reach the page.
// Model and voice names live here so a provider can be retuned in one place.

type Audio = { data: Uint8Array<ArrayBuffer>; mime: string };

const MODELS = {
  openai: { stt: "gpt-4o-transcribe", tts: "gpt-4o-mini-tts" },
  deepgram: { stt: "nova-3" },
  elevenlabs: { stt: "scribe_v1", tts: "eleven_flash_v2_5" },
  groq: { stt: "whisper-large-v3-turbo", tts: "canopylabs/orpheus-v1-english" },
  cartesia: { stt: "ink-whisper", tts: "sonic-3.6", version: "2026-08-14" },
};

async function requireKey(name: KeyName) {
  const key = await getKey(name);
  if (!key) throw new Error(`Add your ${KEY_NAMES[name]} API key in Settings.`);
  return key;
}

async function check(res: Response, provider: KeyName) {
  if (res.ok) return res;
  if (res.status === 401 || res.status === 403) throw new Error(`${KEY_NAMES[provider]} rejected the API key. Check it in Settings.`);
  if (res.status === 429) throw new Error(`${KEY_NAMES[provider]} is rate limiting requests. Try again in a moment.`);
  const detail = (await res.text().catch(() => "")).slice(0, 200);
  throw new Error(`${KEY_NAMES[provider]} error ${res.status}${detail ? `: ${detail}` : ""}`);
}

const extension = (mime: string) => (mime.includes("mp4") ? "mp4" : mime.includes("ogg") ? "ogg" : "webm");

const transcribers: Record<Exclude<SttProvider, "typing">, (audio: Audio) => Promise<string>> = {
  async openai({ data, mime }) {
    const form = new FormData();
    form.append("file", new Blob([data], { type: mime }), `answer.${extension(mime)}`);
    form.append("model", MODELS.openai.stt);
    const res = await check(
      await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${await requireKey("openai")}` },
        body: form,
      }),
      "openai",
    );
    return ((await res.json()) as { text?: string }).text ?? "";
  },

  async deepgram({ data, mime }) {
    const url = `https://api.deepgram.com/v1/listen?model=${MODELS.deepgram.stt}&smart_format=true`;
    const res = await check(
      await fetch(url, {
        method: "POST",
        headers: { Authorization: `Token ${await requireKey("deepgram")}`, "Content-Type": mime },
        body: data,
      }),
      "deepgram",
    );
    const json = (await res.json()) as { results?: { channels?: { alternatives?: { transcript?: string }[] }[] } };
    return json.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "";
  },

  async elevenlabs({ data, mime }) {
    const form = new FormData();
    form.append("file", new Blob([data], { type: mime }), `answer.${extension(mime)}`);
    form.append("model_id", MODELS.elevenlabs.stt);
    const res = await check(
      await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
        method: "POST",
        headers: { "xi-api-key": await requireKey("elevenlabs") },
        body: form,
      }),
      "elevenlabs",
    );
    return ((await res.json()) as { text?: string }).text ?? "";
  },

  async groq({ data, mime }) {
    const form = new FormData();
    form.append("file", new Blob([data], { type: mime }), `answer.${extension(mime)}`);
    form.append("model", MODELS.groq.stt);
    const res = await check(
      await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${await requireKey("groq")}` },
        body: form,
      }),
      "groq",
    );
    return ((await res.json()) as { text?: string }).text ?? "";
  },

  async cartesia({ data, mime }) {
    const form = new FormData();
    form.append("file", new Blob([data], { type: mime }), `answer.${extension(mime)}`);
    form.append("model", MODELS.cartesia.stt);
    const res = await check(
      await fetch("https://api.cartesia.ai/stt", {
        method: "POST",
        headers: { Authorization: `Bearer ${await requireKey("cartesia")}`, "Cartesia-Version": MODELS.cartesia.version },
        body: form,
      }),
      "cartesia",
    );
    return ((await res.json()) as { text?: string }).text ?? "";
  },
};

const speakers: Record<Exclude<TtsProvider, "system">, (text: string, voice: string) => Promise<Audio>> = {
  async openai(text, voice) {
    const res = await check(
      await fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        headers: { Authorization: `Bearer ${await requireKey("openai")}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: MODELS.openai.tts, voice, input: text, response_format: "mp3" }),
      }),
      "openai",
    );
    return { data: new Uint8Array(await res.arrayBuffer()), mime: "audio/mpeg" };
  },

  async deepgram(text, voice) {
    const res = await check(
      await fetch(`https://api.deepgram.com/v1/speak?model=${encodeURIComponent(voice)}`, {
        method: "POST",
        headers: { Authorization: `Token ${await requireKey("deepgram")}`, "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      }),
      "deepgram",
    );
    return { data: new Uint8Array(await res.arrayBuffer()), mime: "audio/mpeg" };
  },

  async elevenlabs(text, voice) {
    const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`;
    const res = await check(
      await fetch(url, {
        method: "POST",
        headers: { "xi-api-key": await requireKey("elevenlabs"), "Content-Type": "application/json" },
        body: JSON.stringify({ text, model_id: MODELS.elevenlabs.tts }),
      }),
      "elevenlabs",
    );
    return { data: new Uint8Array(await res.arrayBuffer()), mime: "audio/mpeg" };
  },

  async groq(text, voice) {
    const res = await check(
      await fetch("https://api.groq.com/openai/v1/audio/speech", {
        method: "POST",
        headers: { Authorization: `Bearer ${await requireKey("groq")}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: MODELS.groq.tts, voice, input: text, response_format: "wav" }),
      }),
      "groq",
    );
    return { data: new Uint8Array(await res.arrayBuffer()), mime: "audio/wav" };
  },

  async cartesia(text, voice) {
    const res = await check(
      await fetch("https://api.cartesia.ai/tts/bytes", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await requireKey("cartesia")}`,
          "Cartesia-Version": MODELS.cartesia.version,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model_id: MODELS.cartesia.tts,
          transcript: text,
          voice: { id: voice },
          output_format: { container: "mp3", sample_rate: 44100, bit_rate: 128000 },
          language: "en",
        }),
      }),
      "cartesia",
    );
    return { data: new Uint8Array(await res.arrayBuffer()), mime: "audio/mpeg" };
  },
};

export function registerSpeech() {
  ipcMain.handle("speech:transcribe", async (_e, data: Uint8Array<ArrayBuffer>, mime: string) => {
    const { stt } = await loadSettings();
    if (stt === "typing") throw new Error("Speech-to-text is off. Type your answer instead.");
    return (await transcribers[stt]({ data, mime })).trim();
  });

  // Returns null for the system voice: the page speaks with speechSynthesis itself.
  ipcMain.handle("speech:speak", async (_e, text: string): Promise<Audio | null> => {
    const { tts, voices } = await loadSettings();
    return tts === "system" ? null : speakers[tts](text, voices[tts] || DEFAULT_VOICES[tts]);
  });
}
