import { cancelLine, planInterview, reviewInterview, streamLine } from "../core/interviewer";
import { setPlatform } from "../core/platform";
import { listSessions, removeSession, saveSession } from "../core/sessions";
import { saveKey, saveSettings, settingsView } from "../core/settings";
import { speak, transcribe } from "../core/speech";
import type { Api } from "../preload";
import { Native } from "./native";
import { mobilePlatform } from "./platform";

// The same `window.krackloop` the desktop preload script exposes, run in the page: on iOS there's
// no separate main process, so src/core runs here, on top of the native platform.

setPlatform(mobilePlatform);

const nothing = async () => {};

// First-run setup (src/renderer/setup.ts): shown until it's finished or skipped through, and resumed
// at the step it was left on.
const ONBOARDING = "onboarding.json";
type Onboarding = { completed: boolean; step: string | null };

async function onboardingState(): Promise<Onboarding> {
  try {
    const saved = JSON.parse((await mobilePlatform.read(ONBOARDING)) ?? "{}");
    return { completed: saved.completed === true, step: typeof saved.step === "string" ? saved.step : null };
  } catch {
    return { completed: false, step: null };
  }
}

const api: Api = {
  onboarding: {
    state: async () => ({ platform: "ios", ...(await onboardingState()) }),
    save: (step, completed = false) => mobilePlatform.write(ONBOARDING, JSON.stringify({ step, completed })),
  },
  screen: { status: async () => "granted", openSettings: nothing, closeHelper: nothing },
  notifications: { test: async () => false, openSettings: nothing, onClick: () => {} },
  helper: { info: async () => ({ name: "KrackLoop", icon: "" }), startDrag: () => {}, close: nothing },
  sessions: { list: listSessions, save: saveSession, remove: removeSession },
  settings: { get: settingsView, set: saveSettings, setKey: saveKey },
  interview: {
    plan: planInterview,
    next(setup, plan, turns, onEvent) {
      const id = crypto.randomUUID();
      let live = true;
      streamLine(id, setup, plan, turns, (event) => live && onEvent(event));
      return () => {
        live = false;
        cancelLine(id);
      };
    },
    review: reviewInterview,
  },
  keepAwake: (on) => Native.keepAwake({ on }),
  speech: {
    // getUserMedia shows the system prompt itself (NSMicrophoneUsageDescription).
    requestMic: async () => true,
    transcribe,
    speak,
  },
  relaunch: async () => location.reload(),
};

window.krackloop = api;
