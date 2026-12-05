import { contextBridge, ipcRenderer } from "electron";
import type { Feedback, Plan, Session, Setup, Turn } from "../core/sessions";
import type { LineEvent } from "../core/interviewer";
import type { KeyName, Settings, SettingsView } from "../core/settings";
import type { UpdateState } from "../main/updater";

export type { Feedback, Focus, Kind, Level, Plan, Session, Setup, Turn, Verdict } from "../core/sessions";
export type { LineEvent } from "../core/interviewer";
export type { Board, BoardEdge, BoardNode, BoardOps } from "../core/board";
export type { KeyName, LlmProvider, SettingsView, SttProvider, TtsProvider } from "../core/settings";
export type { UpdateState } from "../main/updater";

export type ScreenStatus = "not-determined" | "granted" | "denied" | "restricted" | "unknown";
export type OnboardingState = { platform: string; completed: boolean; step: string | null };

const api = {
  onboarding: {
    state: (): Promise<OnboardingState> => ipcRenderer.invoke("onboarding:state"),
    save: (step: string | null, completed = false): Promise<void> =>
      ipcRenderer.invoke("onboarding:save", { step, completed }),
  },
  screen: {
    status: (): Promise<ScreenStatus> => ipcRenderer.invoke("screen:status"),
    openSettings: (): Promise<void> => ipcRenderer.invoke("screen:open-settings"),
    closeHelper: (): Promise<void> => ipcRenderer.invoke("screen:close-helper"),
  },
  notifications: {
    test: (): Promise<boolean> => ipcRenderer.invoke("notifications:test"),
    openSettings: (): Promise<void> => ipcRenderer.invoke("notifications:open-settings"),
    onClick: (callback: () => void) => {
      ipcRenderer.on("notifications:clicked", () => callback());
    },
  },
  // Used by the floating drag panel (drag.html).
  helper: {
    info: (): Promise<{ name: string; icon: string }> => ipcRenderer.invoke("helper:info"),
    startDrag: () => ipcRenderer.send("helper:start-drag"),
    close: (): Promise<void> => ipcRenderer.invoke("screen:close-helper"),
  },
  sessions: {
    list: (): Promise<Session[]> => ipcRenderer.invoke("sessions:list"),
    save: (session: Session): Promise<void> => ipcRenderer.invoke("sessions:save", session),
    remove: (id: string): Promise<void> => ipcRenderer.invoke("sessions:remove", id),
  },
  settings: {
    get: (): Promise<SettingsView> => ipcRenderer.invoke("settings:get"),
    set: (next: Partial<Settings>): Promise<SettingsView> => ipcRenderer.invoke("settings:set", next),
    setKey: (name: KeyName, value: string): Promise<SettingsView> => ipcRenderer.invoke("settings:set-key", name, value),
  },
  // Sign in with ChatGPT: runs the interviewer on the candidate's ChatGPT plan, no API key.
  chatgpt: {
    signIn: (): Promise<SettingsView> => ipcRenderer.invoke("chatgpt:sign-in"),
    signOut: (): Promise<SettingsView> => ipcRenderer.invoke("chatgpt:sign-out"),
    welcomed: (): Promise<void> => ipcRenderer.invoke("chatgpt:welcomed"),
    manageUsage: (): Promise<void> => ipcRenderer.invoke("chatgpt:manage-usage"),
  },
  interview: {
    plan: (setup: Setup): Promise<Plan> => ipcRenderer.invoke("interview:plan", setup),
    // Streams the interviewer's next line: onEvent gets each sentence as soon as it's written, then the end.
    next(setup: Setup, plan: Plan, turns: Turn[], onEvent: (event: LineEvent) => void) {
      const id = crypto.randomUUID();
      const listener = (_e: unknown, event: LineEvent) => {
        if (event.id !== id) return;
        if (event.type === "end" || event.type === "error") ipcRenderer.off("interview:event", listener);
        onEvent(event);
      };
      ipcRenderer.on("interview:event", listener);
      ipcRenderer.invoke("interview:next", id, setup, plan, turns);
      return () => {
        ipcRenderer.off("interview:event", listener);
        ipcRenderer.invoke("interview:cancel", id);
      };
    },
    review: (setup: Setup, plan: Plan | null, turns: Turn[], board?: string): Promise<Feedback> =>
      ipcRenderer.invoke("interview:review", setup, plan, turns, board),
  },
  // Keeps the display awake for the length of an interview.
  keepAwake: (on: boolean): Promise<void> => ipcRenderer.invoke("power:keep-awake", on),
  speech: {
    requestMic: (): Promise<boolean> => ipcRenderer.invoke("mic:request"),
    transcribe: (audio: Uint8Array<ArrayBuffer>, mime: string): Promise<string> => ipcRenderer.invoke("speech:transcribe", audio, mime),
    speak: (text: string): Promise<{ data: Uint8Array<ArrayBuffer>; mime: string } | null> => ipcRenderer.invoke("speech:speak", text),
  },
  relaunch: (): Promise<void> => ipcRenderer.invoke("app:relaunch"),
  // New versions of the desktop app: install() restarts into a downloaded update, or opens the download page on macOS.
  updates: {
    state: (): Promise<UpdateState> => ipcRenderer.invoke("updates:state"),
    onChange: (callback: (state: UpdateState) => void) => {
      ipcRenderer.on("updates:state", (_e, state: UpdateState) => callback(state));
    },
    install: (): Promise<void> => ipcRenderer.invoke("updates:install"),
  },
};

export type Api = typeof api;

contextBridge.exposeInMainWorld("krackloop", api);
