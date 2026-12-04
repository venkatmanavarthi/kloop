// Electron entry for scripts/screenshots.ts: loads the built app with sample data (stub.ts), walks
// through its screens and saves each one as a PNG in website/screenshots/.
import { app, BrowserWindow } from "electron";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = process.env.KRACKLOOP_ROOT!;
const out = join(root, "website", "screenshots");
const WIDTH = 1440;
const HEIGHT = 900;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: false,
    backgroundColor: "#0a0a0a",
    webPreferences: { preload: join(root, "dist", "screenshots", "stub.cjs"), sandbox: false, contextIsolation: true },
  });
  await win.loadFile(join(root, "dist", "renderer", "index.html"));
  const run = (js: string) => win.webContents.executeJavaScript(js);
  const click = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  // Every row is a button; pick one by the text it shows.
  const clickRow = (text: string) => run(`[...document.querySelectorAll(".row")].find((r) => r.textContent.includes(${JSON.stringify(text)})).click()`);

  await mkdir(out, { recursive: true });
  async function shot(name: string) {
    await wait(700);
    const image = await win.webContents.capturePage();
    await writeFile(join(out, `${name}.png`), image.toPNG());
    console.log(`saved website/screenshots/${name}.png`);
  }

  // Skip the launch intro straight to the app.
  await wait(500);
  await run(`document.documentElement.classList.add("skip"); dispatchEvent(new PointerEvent("pointerdown"));`);
  await wait(1200);
  await shot("home");

  await click('[data-kind-pick="jd"]');
  await run(`
    const form = document.getElementById("setup");
    form.elements.jobDescription.value = "ICU Registered Nurse, St Mary's Hospital. Provide direct care to critically ill adults, titrate vasoactive infusions, manage ventilated patients and lead rapid responses. 2+ years acute care experience, ACLS required.";
    form.elements.role.value = "ICU Nurse";
    form.elements.company.value = "St Mary's Hospital";
    document.activeElement.blur();
  `);
  await shot("setup");

  await click('[data-action="home"]');
  await wait(300);
  await clickRow("URL shortener");
  await shot("feedback");

  await run(`window.screenshots.interview()`);
  await click('.screen[data-screen="feedback"] [data-action="home"]');
  await wait(300);
  await clickRow("URL shortener");
  await wait(1200);
  await shot("interview");

  await click('[data-action="end"]');
  await wait(300);
  await click('[data-action="settings"]');
  await shot("settings");

  app.exit(0);
});
