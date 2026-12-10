// Shared by the Electron app and the website. Keep in sync with shared/theme.css.

export const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Inter, Roboto, sans-serif';
export const WHITE = "#f5f5f5";
export const GRAY = "#6e6e6e";

// Canvas drawings take their colors from the page, so they work on the website's dark theme and the app's light one.
const cssVar = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/** The main ink: --fg. */
export const inkColor = () => cssVar("--fg", WHITE);
/** The dimmer ink, for "Loop" in the wordmark: --fg-soft. */
export const softInkColor = () => cssVar("--fg-soft", GRAY);
