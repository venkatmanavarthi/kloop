import { KEY_NAMES, MODEL_PRESETS } from "../core/providers";
import type { KeyName, LlmProvider, SettingsView, SttProvider } from "../preload";

// The first-run steps: pick who plays the interviewer, add its key, pick how the interview sounds
// (and that provider's key), then allow the microphone. Everything chosen here is an ordinary
// setting, so it can all be changed later in Settings.

const api = window.krackloop;

export type Step = { enter(): void; leave(): void };
export type SetupStepId = "welcome" | "interviewer" | "key" | "voice" | "mic";
export const SETUP_ORDER: SetupStepId[] = ["welcome", "interviewer", "key", "voice", "mic"];

type Choice<T extends string> = { value: T; name: string; text: string };

const INTERVIEWERS: Choice<LlmProvider>[] = [
  { value: "anthropic", name: "Anthropic (Claude)", text: "The default. Thoughtful follow-ups and detailed feedback." },
  { value: "openai", name: "OpenAI", text: "GPT models. One key can also cover voice." },
  { value: "gemini", name: "Google Gemini", text: "Fast, with a free tier in Google AI Studio." },
  { value: "openrouter", name: "OpenRouter", text: "One key for hundreds of models." },
  { value: "groq", name: "Groq", text: "Very fast open models." },
  { value: "ollama", name: "Ollama", text: "A free model running on your own computer." },
];

// Each voice provider also transcribes, so one choice sets both. "typing" is the free option.
type Speech = Exclude<SttProvider, "typing"> | "typing";
const VOICES: Choice<Speech>[] = [
  { value: "openai", name: "OpenAI", text: "Natural voice and accurate transcription." },
  { value: "elevenlabs", name: "ElevenLabs", text: "The most lifelike voices." },
  { value: "cartesia", name: "Cartesia", text: "Very low latency, so replies start quickly." },
  { value: "deepgram", name: "Deepgram", text: "Fast transcription and a clear voice." },
  { value: "groq", name: "Groq", text: "Quick Whisper transcription." },
  { value: "typing", name: "Type my answers", text: "Free. Your device's voice reads the questions." },
];

const KEY_PLACEHOLDER: Record<KeyName, string> = {
  anthropic: "sk-ant-…",
  openai: "sk-…",
  gemini: "From Google AI Studio",
  openrouter: "sk-or-…",
  groq: "gsk_…",
  deepgram: "Paste your Deepgram key",
  elevenlabs: "sk_…",
  cartesia: "sk_car_…",
};

// Where to make one. Plain text: tapping a link would leave the app.
const KEY_WHERE: Record<KeyName, string> = {
  anthropic: "console.anthropic.com → API keys",
  openai: "platform.openai.com → API keys",
  gemini: "aistudio.google.com → Get API key",
  openrouter: "openrouter.ai → Keys",
  groq: "console.groq.com → API keys",
  deepgram: "console.deepgram.com → API keys",
  elevenlabs: "elevenlabs.io → Developers → API keys",
  cartesia: "play.cartesia.ai → API keys",
};

const OLLAMA_EXAMPLE = "http://192.168.1.20:11434/v1";

const $ = <T extends HTMLElement = HTMLElement>(section: HTMLElement, selector: string) => section.querySelector<T>(selector)!;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function showError(section: HTMLElement, error: unknown) {
  const el = $(section, "[data-error]");
  el.hidden = !error;
  el.textContent = error ? message(error) : "";
}

// A radio group of cards. Returns a way to set the selection; onPick fires on taps.
function choices<T extends string>(section: HTMLElement, list: Choice<T>[], onPick: (value: T) => void) {
  const group = $(section, "[data-choices]");
  const buttons = list.map((choice) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "choice";
    button.setAttribute("role", "radio");
    button.dataset.value = choice.value;
    button.append(
      Object.assign(document.createElement("span"), { className: "choice__name", textContent: choice.name }),
      Object.assign(document.createElement("span"), { className: "choice__text", textContent: choice.text }),
    );
    button.addEventListener("click", () => {
      select(choice.value);
      onPick(choice.value);
    });
    return button;
  });
  group.replaceChildren(...buttons);
  function select(value: T) {
    for (const b of buttons) b.setAttribute("aria-checked", String(b.dataset.value === value));
  }
  return select;
}

// Remembers the latest settings between steps, so each step opens with what was chosen.
let view: SettingsView | null = null;
const load = async () => (view = await api.settings.get());

export function setupSteps(sections: Map<string, HTMLElement>, advance: () => void, platform: string): Record<SetupStepId, Step> {
  const desktop = platform !== "ios";
  return {
    welcome: { enter() {}, leave() {} },
    interviewer: interviewerStep(sections.get("interviewer")!),
    key: keyStep(sections.get("key")!, advance, desktop),
    voice: voiceStep(sections.get("voice")!, advance),
    mic: micStep(sections.get("mic")!, advance, platform),
  };
}

function interviewerStep(section: HTMLElement): Step {
  const select = choices(section, INTERVIEWERS, async (llm) => {
    view = await api.settings.set({ llm });
  });
  return {
    async enter() {
      select((await load()).llm);
    },
    leave() {},
  };
}

function keyStep(section: HTMLElement, advance: () => void, desktop: boolean): Step {
  const input = $<HTMLInputElement>(section, "[data-input]");
  const save = $<HTMLButtonElement>(section, '[data-action="save"]');
  let llm: LlmProvider = "anthropic";

  async function enter() {
    showError(section, null);
    const settings = await load();
    llm = settings.llm;
    const preset = MODEL_PRESETS[llm];
    const key = preset.key;
    input.value = "";
    if (!key && desktop) {
      // Ollama on this computer needs no key; another address is optional.
      $(section, "[data-title]").textContent = "Where is Ollama running?";
      $(section, "[data-lede]").textContent = "Ollama needs no key. Leave this empty to use Ollama on this computer, or enter another machine's address.";
      $(section, "[data-label]").textContent = "Ollama URL (optional)";
      input.type = "url";
      input.placeholder = "http://localhost:11434/v1";
      input.value = settings.ollamaUrl;
      $(section, "[data-hint]").textContent = "Install it from ollama.com and pull a model first.";
      save.textContent = "Continue";
      return;
    }
    if (!key) {
      // Ollama: no key, but "localhost" is the phone itself, so it needs the computer's address.
      $(section, "[data-title]").textContent = "Where is Ollama running?";
      $(section, "[data-lede]").textContent =
        "Ollama runs on your computer, so the app needs that computer's address on your Wi-Fi. Start Ollama with OLLAMA_HOST=0.0.0.0 so it accepts connections from your phone.";
      $(section, "[data-label]").textContent = "Ollama URL";
      input.type = "url";
      input.placeholder = OLLAMA_EXAMPLE;
      input.value = settings.ollamaUrl;
      $(section, "[data-hint]").textContent = "Find your computer's address in its Wi-Fi settings.";
      save.textContent = "Save and continue";
      return;
    }
    const saved = settings.keys[key] === "saved";
    $(section, "[data-title]").textContent = `Add your ${KEY_NAMES[key]} key`;
    $(section, "[data-lede]").textContent = `It's kept in this device's keychain and only ever sent to ${KEY_NAMES[key]}.`;
    $(section, "[data-label]").textContent = `${KEY_NAMES[key]} API key`;
    input.type = "password";
    input.placeholder = saved ? "Saved. Paste a new key to replace it" : KEY_PLACEHOLDER[key];
    $(section, "[data-hint]").textContent = `Make one at ${KEY_WHERE[key]}.`;
    save.textContent = saved ? "Continue" : "Save and continue";
  }

  save.addEventListener("click", async () => {
    showError(section, null);
    const value = input.value.trim();
    const key = MODEL_PRESETS[llm].key;
    try {
      if (!key) {
        if (value && !/^https?:\/\//i.test(value)) throw new Error("Start the address with http:// or https://.");
        view = await api.settings.set({ ollamaUrl: value });
      } else if (value) {
        view = await api.settings.setKey(key, value);
      } else if (view?.keys[key] !== "saved") {
        throw new Error(`Paste your ${KEY_NAMES[key]} key, or skip and add it later in Settings.`);
      }
      input.value = "";
      advance();
    } catch (error) {
      showError(section, error);
    }
  });
  input.addEventListener("keydown", (e) => e.key === "Enter" && save.click());

  return { enter, leave() {} };
}

function voiceStep(section: HTMLElement, advance: () => void): Step {
  const field = $(section, "[data-key-field]");
  const input = $<HTMLInputElement>(section, "[data-input]");
  const hint = $(section, "[data-hint]");
  let speech: Speech = "openai";

  // A voice provider needs its key; ask for it here unless it's already saved.
  function render() {
    showError(section, null);
    const key = speech === "typing" ? null : (speech as KeyName);
    const needed = key !== null && view?.keys[key] !== "saved";
    field.hidden = !needed;
    hint.hidden = !needed;
    if (key && needed) {
      $(section, "[data-label]").textContent = `${KEY_NAMES[key]} API key`;
      input.placeholder = KEY_PLACEHOLDER[key];
      hint.textContent = `Make one at ${KEY_WHERE[key]}. You can also add it later in Settings.`;
    }
  }

  const select = choices(section, VOICES, (value) => {
    speech = value;
    input.value = "";
    render();
    // On a phone the key field opens below the list: bring it into view.
    if (!field.hidden) field.scrollIntoView({ behavior: "smooth", block: "center" });
  });

  $(section, '[data-action="save"]').addEventListener("click", async () => {
    showError(section, null);
    try {
      view =
        speech === "typing"
          ? await api.settings.set({ stt: "typing", tts: "system" })
          : await api.settings.set({ stt: speech, tts: speech });
      const value = input.value.trim();
      if (speech !== "typing" && value) view = await api.settings.setKey(speech, value);
      input.value = "";
      advance();
    } catch (error) {
      showError(section, error);
    }
  });

  return {
    async enter() {
      const settings = await load();
      speech = settings.stt === "typing" ? "typing" : settings.stt;
      select(speech);
      render();
    },
    leave() {},
  };
}

function micStep(section: HTMLElement, advance: () => void, platform: string): Step {
  const allow = $<HTMLButtonElement>(section, '[data-action="mic"]');
  const finish = $<HTMLButtonElement>(section, '[data-action="finish"]');
  const skip = $<HTMLButtonElement>(section, '[data-action="finish-skip"]');
  const status = $(section, "[data-status]");
  const hint = $(section, "[data-hint]");

  function setStatus(state: "off" | "wait" | "on", text: string) {
    status.dataset.state = state;
    status.textContent = text;
  }

  function ready(text?: string) {
    allow.hidden = true;
    skip.hidden = true;
    finish.hidden = false;
    hint.hidden = !text;
    hint.textContent = text ?? "";
  }

  allow.addEventListener("click", async () => {
    setStatus("wait", "Waiting for your answer…");
    try {
      // Asking once here means the first interview starts without a system prompt in the way.
      // macOS asks through the app itself first (see mic:request in src/main).
      if (platform !== "ios" && !(await api.speech.requestMic())) throw new Error("denied");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
      setStatus("on", "Microphone is on");
      ready();
    } catch {
      setStatus("off", "Microphone is off");
      ready(
        platform === "darwin"
          ? "Turn it on any time in System Settings → Privacy & Security → Microphone, or choose to type your answers in KrackLoop's Settings."
          : platform === "ios"
            ? "Turn it on any time in the Settings app under KrackLoop, or choose to type your answers in KrackLoop's Settings."
            : "Turn it on any time in your system's privacy settings, or choose to type your answers in KrackLoop's Settings.",
      );
    }
  });
  finish.addEventListener("click", advance);
  skip.addEventListener("click", advance);

  return {
    async enter() {
      const typing = (await load()).stt === "typing";
      // Typing needs no microphone: this step just says it's done.
      status.hidden = typing;
      $(section, "[data-eyebrow]").textContent = typing ? "Done" : "Microphone";
      $(section, "[data-title]").textContent = typing ? "You're all set" : "Let KrackLoop hear your answers";
      $(section, "[data-lede]").textContent = typing
        ? "Pick a kind of interview to start. Everything you chose is in Settings if you want to change it."
        : "It only listens while an interview is running, and your audio goes only to the transcription provider you picked.";
      if (typing) ready();
    },
    leave() {},
  };
}
