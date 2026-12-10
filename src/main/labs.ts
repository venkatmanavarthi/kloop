import { app, BrowserWindow, ipcMain, shell, type WebContents } from "electron";
import { join, resolve } from "node:path";
import * as labs from "../core/labs/runner";
import { LABS_URL } from "../core/labs/remote";

// The Labs page's side of src/core/labs: Docker and the lab scripts run here in the main process,
// never in the page. Long operations stream status lines; terminals stream their output.

const send = (sender: WebContents, channel: string, payload: unknown) => {
  if (!sender.isDestroyed()) sender.send(channel, payload);
};

export function registerLabs() {
  // Labs are downloaded from their own repo and cached, so they keep working offline. To write labs,
  // KRACKLOOP_LABS_DIR reads a local checkout of that repo's labs/ folder instead; KRACKLOOP_LABS_URL
  // downloads from another copy (say, a local server for its dist/ folder).
  const dir = process.env.KRACKLOOP_LABS_DIR;
  labs.setLabsSource(
    dir
      ? { kind: "dir", dir: resolve(dir) }
      : { kind: "remote", url: process.env.KRACKLOOP_LABS_URL || LABS_URL, cache: join(app.getPath("userData"), "labs-cache") },
    () => {
      for (const win of BrowserWindow.getAllWindows()) send(win.webContents, "labs:catalog-changed", null);
    },
  );

  ipcMain.handle("labs:catalog", () => labs.catalog());
  ipcMain.handle("labs:refresh", async () => {
    await labs.refreshLabs();
    return labs.catalog();
  });
  ipcMain.handle("labs:docker", () => labs.dockerStatus());
  ipcMain.handle("labs:get-docker", () => shell.openExternal("https://docs.docker.com/get-started/get-docker/"));

  ipcMain.handle("labs:open", (event, labId: string) => labs.openLab(labId, (e) => send(event.sender, "labs:status", { labId, ...e })));
  ipcMain.handle("labs:check", (_e, labId: string) => labs.checkStep(labId));
  ipcMain.handle("labs:next", (event, labId: string) => labs.nextStep(labId, (e) => send(event.sender, "labs:status", { labId, ...e })));
  ipcMain.handle("labs:reset", (event, labId: string) => labs.resetStep(labId, (e) => send(event.sender, "labs:status", { labId, ...e })));
  ipcMain.handle("labs:restart", (_e, labId: string) => labs.restartLab(labId));
  ipcMain.handle("labs:solution", (_e, labId: string) => labs.solution(labId));

  ipcMain.handle("labs:files", (_e, labId: string) => labs.listFiles(labId));
  ipcMain.handle("labs:read", (_e, labId: string, path: string) => labs.readLabFile(labId, path));
  ipcMain.handle("labs:write", (_e, labId: string, path: string, text: string) => labs.writeLabFile(labId, path, text));

  ipcMain.handle("labs:shell-open", (event, labId: string, cols: number, rows: number) =>
    labs.openShell(
      labId,
      { cols, rows },
      (id, data) => send(event.sender, "labs:shell-data", { id, data }),
      (id) => send(event.sender, "labs:shell-exit", { id }),
    ),
  );
  // Keystrokes are fire-and-forget: no reply needed, and no round trip per key.
  ipcMain.on("labs:shell-write", (_e, id: string, data: string) => labs.writeShell(id, data));
  ipcMain.on("labs:shell-resize", (_e, id: string, cols: number, rows: number) => labs.resizeShell(id, cols, rows));
  ipcMain.handle("labs:shell-close", (_e, id: string) => labs.closeShell(id));

  ipcMain.handle("labs:tutor", (event, id: string, labId: string, question: string, lastCheck: string) => {
    labs.askTutor(id, labId, question, lastCheck, (e) => send(event.sender, "labs:tutor-event", e));
  });
  ipcMain.handle("labs:tutor-cancel", (_e, id: string) => labs.cancelTutor(id));

  // Lab containers shouldn't keep running after the app. Best effort, and quitting never waits on it
  // (an update may be installing).
  app.on("before-quit", () => {
    labs.stopAll().catch(() => {});
  });
}
