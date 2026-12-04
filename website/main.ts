import { startBlanket } from "../shared/blanket";
import { drawWordmark } from "../shared/wordmark";

// Put the visitor's platform first as the primary download; anyone we can't tell gets macOS first.
const downloads = document.getElementById("downloads")!;
const agent = navigator.userAgent;
const apple = /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);
const os = apple ? "ios" : /Windows/.test(agent) ? "windows" : /Linux|X11/.test(agent) && !/Android/.test(agent) ? "linux" : "mac";
for (const button of downloads.querySelectorAll<HTMLElement>("[data-os]")) {
  const mine = button.dataset.os === os;
  button.classList.toggle("btn--primary", mine);
  button.classList.toggle("btn--ghost", !mine);
  if (mine) downloads.prepend(button);
}

// iPhone and iPad get the TestFlight beta; other phones can't install the app, so say so above the buttons.
if (/Android/.test(agent)) {
  document.getElementById("phone-note")?.removeAttribute("hidden");
}

const wordmark = document.getElementById("wordmark") as HTMLCanvasElement | null;
if (wordmark) drawWordmark(wordmark);

// The blanket is fixed behind the whole page, so it is always on screen.
const blanket = document.getElementById("blanket") as HTMLCanvasElement | null;
if (blanket) startBlanket(blanket);
