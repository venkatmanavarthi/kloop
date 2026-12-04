// Captures the app's screens for the website: `bun run screenshots` → website/screenshots/*.png.
// Runs the real built renderer in a hidden Electron window with sample data (screenshots/stub.ts)
// in place of the real preload, so no API keys or saved interviews are needed.
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

await Bun.$`bun run build`.cwd(root).quiet();

const build = await Bun.build({
  entrypoints: [resolve(root, "scripts/screenshots/main.ts"), resolve(root, "scripts/screenshots/stub.ts")],
  outdir: resolve(root, "dist/screenshots"),
  naming: "[name].cjs",
  target: "node",
  format: "cjs",
  external: ["electron"],
});
if (!build.success) {
  for (const log of build.logs) console.error(log);
  process.exit(1);
}

// The electron package's main export is the path to its binary.
const electron = require("electron") as unknown as string;
const proc = Bun.spawn(
  // A fake microphone, so the interview screen shows the app listening rather than asking for access.
  [electron, resolve(root, "dist/screenshots/main.cjs"), "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  { env: { ...process.env, KRACKLOOP_ROOT: root }, stdio: ["inherit", "inherit", "inherit"] },
);
process.exit(await proc.exited);
