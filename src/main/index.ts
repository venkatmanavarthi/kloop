import { app, BrowserWindow, ipcMain, Menu, powerSaveBlocker, screen, systemPreferences } from "electron";
import { closeHelper, registerOnboarding } from "./onboarding";
import { registerCore } from "./ipc";
import { registerLabs } from "./labs";
import { registerUpdates } from "./updater";
import { BACKGROUND, distFile, iconFile, webPreferences } from "./shared";

// A second launch should focus the existing window, not boot another app.
if (!app.requestSingleInstanceLock()) app.exit(0);

// Skip building the default menu; it costs time on every launch. macOS still needs an Edit menu,
// though: without one, ⌘C, ⌘V and ⌘A do nothing in text fields, so keys can't be pasted.
Menu.setApplicationMenu(process.platform === "darwin" ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }]) : null);

// Windows only delivers toasts for apps with an AppUserModelID; in dev the exe path stands in.
if (process.platform === "win32") app.setAppUserModelId(app.isPackaged ? "com.krackloop.app" : process.execPath);

let win: BrowserWindow | null = null;

function createWindow() {
  // Fill the work area (screen minus dock and menu bar) of the display the user is on.
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  win = new BrowserWindow({
    ...workArea,
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: BACKGROUND,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    // macOS takes the window icon from the app bundle; Windows and Linux read it from here.
    icon: process.platform === "darwin" ? undefined : iconFile(process.platform === "win32" ? "icon.ico" : "icon.png"),
    webPreferences: webPreferences(),
  });

  // Reveal only once the first frame is painted, so the intro starts on a ready surface.
  win.once("ready-to-show", () => win?.show());
  win.on("closed", () => {
    win = null;
    closeHelper();
    // Closing the window mid-interview never reaches the page's own "stop".
    keepAwake(false);
  });
  win.loadFile(distFile("renderer", "index.html"));
}

app.on("second-instance", () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

registerOnboarding(() => win);
registerCore();
registerLabs();
registerUpdates();

// A 45-minute interview shouldn't be interrupted by the display sleeping.
let awake: number | null = null;
function keepAwake(on: boolean) {
  if (on && awake === null) awake = powerSaveBlocker.start("prevent-display-sleep");
  if (!on && awake !== null) {
    powerSaveBlocker.stop(awake);
    awake = null;
  }
}
ipcMain.handle("power:keep-awake", (_e, on: boolean) => keepAwake(on === true));

// macOS asks once for the microphone; elsewhere access is granted by the OS settings.
ipcMain.handle("mic:request", async () =>
  process.platform === "darwin" ? systemPreferences.askForMediaAccess("microphone") : true,
);

app.whenReady().then(() => {
  // A packaged app gets assets/icon.icns from its bundle; unpackaged, the Dock would show Electron's.
  if (process.platform === "darwin" && !app.isPackaged) app.dock?.setIcon(iconFile("icon.png"));
  createWindow();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
