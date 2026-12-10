import { app, ipcMain } from "electron";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Where first-run setup got to, so it resumes after a restart. Setup asks for nothing the app
// doesn't use today: the microphone is requested from the mic step (see mic:request in index.ts).

type Saved = { completed: boolean; step: string | null };

const statePath = () => join(app.getPath("userData"), "onboarding.json");

async function load(): Promise<Saved> {
  try {
    const saved = JSON.parse(await readFile(statePath(), "utf8"));
    return { completed: saved.completed === true, step: typeof saved.step === "string" ? saved.step : null };
  } catch {
    return { completed: false, step: null };
  }
}

export function registerOnboarding() {
  // `--onboarding` (see scripts/onboarding.ts) replays it from the start, ignoring saved progress.
  const replay = process.argv.includes("--onboarding");
  ipcMain.handle("onboarding:state", async () => ({
    platform: process.platform,
    ...(replay ? { completed: false, step: null } : await load()),
  }));

  ipcMain.handle("onboarding:save", (_e, saved: Saved) =>
    writeFile(
      statePath(),
      JSON.stringify({ completed: saved?.completed === true, step: typeof saved?.step === "string" ? saved.step : null }),
    ),
  );
}
