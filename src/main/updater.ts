import { app, BrowserWindow, ipcMain, shell } from "electron";
import { autoUpdater } from "electron-updater";

// Keeps the desktop app up to date from the GitHub releases the build workflow publishes
// (electron-builder's latest*.yml files say what the newest version is).
//
// Windows and the Linux AppImage download updates in the background and install them when the app
// quits, or right away from the "Restart to update" button. macOS builds aren't code signed yet, and
// macOS only installs signed updates, so there the app says a new version is out and links to it.

export type UpdateState =
  | { status: "none" }
  | { status: "available"; version: string } // macOS: download it from the release page
  | { status: "downloading"; version: string }
  | { status: "ready"; version: string }; // installs on quit, or now with install()

const RELEASES = "https://github.com/venkatmanavarthi/kloop/releases/latest";
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;
const manual = process.platform === "darwin";

let state: UpdateState = { status: "none" };

function set(next: UpdateState) {
  state = next;
  for (const win of BrowserWindow.getAllWindows()) if (!win.webContents.isDestroyed()) win.webContents.send("updates:state", state);
}

function check() {
  // Offline, rate limited or no release yet: try again at the next check.
  autoUpdater.checkForUpdates().catch((error) => console.warn("Update check failed:", error?.message ?? error));
}

export function registerUpdates() {
  ipcMain.handle("updates:state", () => state);
  ipcMain.handle("updates:install", () => {
    if (state.status === "ready") autoUpdater.quitAndInstall();
    else if (state.status === "available") shell.openExternal(RELEASES);
  });

  // Development builds have nothing to update to.
  if (!app.isPackaged) return;

  // Failures are reported once below; its own logger would print every request in full.
  autoUpdater.logger = null;
  autoUpdater.autoDownload = !manual;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("error", (error) => console.warn("Update failed:", error?.message ?? error));
  autoUpdater.on("update-available", (info) => set(manual ? { status: "available", version: info.version } : { status: "downloading", version: info.version }));
  autoUpdater.on("update-downloaded", (info) => set({ status: "ready", version: info.version }));

  app.whenReady().then(() => {
    setTimeout(check, 10_000);
    setInterval(check, CHECK_EVERY_MS);
  });
}
