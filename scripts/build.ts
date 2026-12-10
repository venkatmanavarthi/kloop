import { rm } from "node:fs/promises";

const outdir = "dist";
const production = process.env.NODE_ENV !== "development";

await rm(outdir, { recursive: true, force: true });

// Monaco's editor worker for the Labs page, built first and inlined as a string: pages load from
// file://, where a worker can only start from a blob (see src/renderer/labs/monaco.ts).
const worker = await Bun.build({
  entrypoints: ["node_modules/monaco-editor/esm/vs/editor/editor.worker.js"],
  target: "browser",
  format: "esm",
  minify: production,
});
if (!worker.success) {
  for (const log of worker.logs) console.error(log);
  process.exit(1);
}
const workerSource = await worker.outputs[0]!.text();

const builds = await Promise.all([
  // Main process: one minified CommonJS file — the fastest thing for Electron to load.
  Bun.build({
    entrypoints: ["src/main/index.ts"],
    outdir,
    naming: "main.cjs",
    target: "node",
    format: "cjs",
    external: ["electron"],
    minify: production,
  }),
  // Preload: sandboxed, so it may only require "electron" — everything else is bundled in.
  Bun.build({
    entrypoints: ["src/preload/index.ts"],
    outdir,
    naming: "preload.cjs",
    target: "node",
    format: "cjs",
    external: ["electron"],
    minify: production,
  }),
  // Renderer: Bun bundles each HTML entry together with its CSS and TS.
  // drag.html is the floating panel used during the macOS Screen Recording step.
  Bun.build({
    entrypoints: ["src/renderer/index.html", "src/renderer/drag.html"],
    outdir: `${outdir}/renderer`,
    publicPath: "./",
    minify: production,
  }),
  // Labs: its own page and bundle, so Monaco and xterm.js never load with the interview app.
  Bun.build({
    entrypoints: ["src/renderer/labs.html"],
    outdir: `${outdir}/renderer`,
    publicPath: "./",
    minify: production,
    define: { __EDITOR_WORKER__: JSON.stringify(workerSource) },
  }),
]);

for (const build of builds) {
  if (!build.success) {
    for (const log of build.logs) console.error(log);
    process.exit(1);
  }
}

console.log(`built ${builds.flatMap((b) => b.outputs).length} files → ${outdir}/`);
