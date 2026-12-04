import { ipcMain } from "electron";
import { cancelLine, planInterview, reviewInterview, streamLine } from "../core/interviewer";
import { setPlatform } from "../core/platform";
import { listSessions, removeSession, saveSession, type Plan, type Session, type Setup, type Turn } from "../core/sessions";
import { saveKey, saveSettings, settingsView, type KeyName, type Settings } from "../core/settings";
import { speak, transcribe } from "../core/speech";
import { electronPlatform } from "./platform";

// The desktop app runs src/core in the main process, so API keys never reach the page; the preload
// script (src/preload) is the page's side of these channels.
export function registerCore() {
  setPlatform(electronPlatform);

  ipcMain.handle("sessions:list", () => listSessions());
  ipcMain.handle("sessions:save", (_e, session: Session) => saveSession(session));
  ipcMain.handle("sessions:remove", (_e, id: string) => removeSession(id));

  ipcMain.handle("settings:get", () => settingsView());
  ipcMain.handle("settings:set", (_e, next: Partial<Settings>) => saveSettings(next));
  ipcMain.handle("settings:set-key", (_e, name: KeyName, value: string) => saveKey(name, value));

  ipcMain.handle("interview:plan", (_e, setup: Setup) => planInterview(setup));
  // Fire and forget: sentences and the end arrive as "interview:event" messages.
  ipcMain.handle("interview:next", (event, id: string, setup: Setup, plan: Plan, turns: Turn[]) => {
    const sender = event.sender;
    streamLine(id, setup, plan, turns, (line) => !sender.isDestroyed() && sender.send("interview:event", line));
  });
  ipcMain.handle("interview:cancel", (_e, id: string) => cancelLine(id));
  ipcMain.handle("interview:review", (_e, setup: Setup, plan: Plan | null, turns: Turn[], board?: string) =>
    reviewInterview(setup, plan, turns, board),
  );

  ipcMain.handle("speech:transcribe", (_e, data: Uint8Array<ArrayBuffer>, mime: string) => transcribe(data, mime));
  ipcMain.handle("speech:speak", (_e, text: string) => speak(text));
}
