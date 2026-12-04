import { rm, writeFile } from "node:fs/promises";

// Builds the iOS and iPadOS app's page into dist-mobile/, which Capacitor copies into ios/.
// The page is the desktop renderer's index.html with two changes: it starts from src/mobile/main.ts
// (which installs window.krackloop before the app runs), and it's marked as a mobile page.

const outdir = "dist-mobile";
const production = process.env.NODE_ENV !== "development";
// Generated next to main.ts so relative paths resolve; ignored by git.
const page = "src/mobile/index.html";

const html = (await Bun.file("src/renderer/index.html").text())
  .replace('href="./styles.css"', 'href="../renderer/styles.css"')
  .replace('src="./app.ts"', 'src="./main.ts"')
  // Edge to edge under the notch and home indicator (styles.css pads with the safe-area insets),
  // and no pinch zoom: it's an app, not a web page.
  .replace(
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, maximum-scale=1, user-scalable=no" />',
  )
  // Lets styles.css tell the two apart (safe areas, touch sizes).
  .replace('<html lang="en">', '<html lang="en" data-platform="mobile">');
if (!html.includes('src="./main.ts"') || !html.includes("viewport-fit=cover")) throw new Error("src/renderer/index.html changed shape: update scripts/build-mobile.ts.");

await rm(outdir, { recursive: true, force: true });
await writeFile(page, html);

const build = await Bun.build({
  entrypoints: [page],
  outdir,
  publicPath: "./",
  minify: production,
  // WKWebView on iOS 16 lacks a few newer APIs; Safari 16 is the floor Capacitor 9 supports.
  target: "browser",
});
await rm(page, { force: true });

if (!build.success) {
  for (const log of build.logs) console.error(log);
  process.exit(1);
}
console.log(`built ${build.outputs.length} files → ${outdir}/`);
