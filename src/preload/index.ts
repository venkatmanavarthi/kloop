import { contextBridge, ipcRenderer } from "electron";
import type { Feedback, Plan, Session, Setup, Turn } from "../core/sessions";
import type { LineEvent } from "../core/interviewer";
import type { KeyName, Settings, SettingsView } from "../core/settings";
import type { UpdateState } from "../main/updater";
import type { CheckResult, DockerStatus, FileEntry, LabEntry, OpenEvent, Progress, TutorEvent } from "../core/labs/runner";

export type { Feedback, Focus, Kind, Level, Plan, Session, Setup, Turn, Verdict } from "../core/sessions";
export type { LineEvent } from "../core/interviewer";
export type { Board, BoardEdge, BoardNode, BoardOps } from "../core/board";
export type { KeyName, LlmProvider, SettingsView, SttProvider, TtsProvider } from "../core/settings";
export type { UpdateState } from "../main/updater";
export type { CheckResult, DockerStatus, FileEntry, LabEntry, OpenEvent, Progress, TutorEvent } from "../core/labs/runner";

export type LabStatus = OpenEvent & { labId: string };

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
  // Hands-on labs (labs.html): Docker containers, their files and terminals, all driven from main.
  labs: {
    catalog: (): Promise<{ labs: LabEntry[]; errors: string[] }> => ipcRenderer.invoke("labs:catalog"),
    docker: (): Promise<DockerStatus> => ipcRenderer.invoke("labs:docker"),
    /** Opens Docker's install page in the browser. */
    getDocker: (): Promise<void> => ipcRenderer.invoke("labs:get-docker"),
    onStatus: (callback: (status: LabStatus) => void) => {
      const listener = (_e: unknown, status: LabStatus) => callback(status);
      ipcRenderer.on("labs:status", listener);
      return () => void ipcRenderer.off("labs:status", listener);
    },
    open: (labId: string): Promise<LabEntry> => ipcRenderer.invoke("labs:open", labId),
    check: (labId: string): Promise<CheckResult> => ipcRenderer.invoke("labs:check", labId),
    next: (labId: string): Promise<Progress> => ipcRenderer.invoke("labs:next", labId),
    reset: (labId: string): Promise<Progress> => ipcRenderer.invoke("labs:reset", labId),
    restart: (labId: string): Promise<void> => ipcRenderer.invoke("labs:restart", labId),
    solution: (labId: string): Promise<string> => ipcRenderer.invoke("labs:solution", labId),
    files: (labId: string): Promise<FileEntry[]> => ipcRenderer.invoke("labs:files", labId),
    read: (labId: string, path: string): Promise<{ text: string; binary: boolean }> => ipcRenderer.invoke("labs:read", labId, path),
    write: (labId: string, path: string, text: string): Promise<void> => ipcRenderer.invoke("labs:write", labId, path, text),
    // A terminal in the lab's container. Returns its id; output and exit arrive through the callbacks.
    async shell(labId: string, cols: number, rows: number, onData: (data: string) => void, onExit: () => void) {
      const buffered: { id: string; data: string }[] = [];
      let id: string | null = null;
      const data = (_e: unknown, m: { id: string; data: string }) => (id ? m.id === id && onData(m.data) : buffered.push(m));
      const exit = (_e: unknown, m: { id: string }) => {
        if (m.id !== id) return;
        ipcRenderer.off("labs:shell-data", data);
        ipcRenderer.off("labs:shell-exit", exit);
        onExit();
      };
      ipcRenderer.on("labs:shell-data", data);
      ipcRenderer.on("labs:shell-exit", exit);
      try {
        id = (await ipcRenderer.invoke("labs:shell-open", labId, cols, rows)) as string;
      } catch (error) {
        ipcRenderer.off("labs:shell-data", data);
        ipcRenderer.off("labs:shell-exit", exit);
        throw error;
      }
      // The prompt can arrive before the id does.
      for (const m of buffered) if (m.id === id) onData(m.data);
      const shellId = id;
      return {
        write: (text: string) => ipcRenderer.send("labs:shell-write", shellId, text),
        resize: (c: number, r: number) => ipcRenderer.send("labs:shell-resize", shellId, c, r),
        close: () => {
          ipcRenderer.off("labs:shell-data", data);
          ipcRenderer.off("labs:shell-exit", exit);
          return ipcRenderer.invoke("labs:shell-close", shellId) as Promise<void>;
        },
      };
    },
    // Streams the tutor's nudge for the current step; returns a function that stops it.
    tutor(labId: string, question: string, lastCheck: string, onEvent: (event: TutorEvent) => void) {
      const id = crypto.randomUUID();
      const listener = (_e: unknown, event: TutorEvent) => {
        if (event.id !== id) return;
        if (event.type === "end" || event.type === "error") ipcRenderer.off("labs:tutor-event", listener);
        onEvent(event);
      };
      ipcRenderer.on("labs:tutor-event", listener);
      ipcRenderer.invoke("labs:tutor", id, labId, question, lastCheck);
      return () => {
        ipcRenderer.off("labs:tutor-event", listener);
        ipcRenderer.invoke("labs:tutor-cancel", id);
      };
    },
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
