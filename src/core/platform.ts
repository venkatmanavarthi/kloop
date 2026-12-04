import type { KeyName } from "./settings";

// What the interviewer, models, speech, settings and sessions need from the machine they run on.
// The desktop app backs it with Node files, the OS keychain via safeStorage and Node's fetch
// (src/main/platform.ts); the mobile app with the iOS keychain, app files and a native HTTP bridge
// (src/mobile/platform.ts). Nothing in src/core imports Electron or Capacitor directly.

export type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type KeyState = "saved" | "environment" | "missing";

export type Platform = {
  /** Network for provider calls. Must stream response bodies. */
  fetch: Fetch;
  /** A small app data file (settings, history), or null if it doesn't exist yet. */
  read(name: string): Promise<string | null>;
  /** Replaces the file in one step, so a crash never leaves it half written. */
  write(name: string, text: string): Promise<void>;
  /** The key in use: a saved one wins over any the environment provides. */
  getKey(name: KeyName): Promise<string | null>;
  keyState(name: KeyName): Promise<KeyState>;
  /** An empty value removes the saved key. */
  setKey(name: KeyName, value: string): Promise<void>;
};

let current: Platform | null = null;

export function setPlatform(next: Platform) {
  current = next;
}

export function platform(): Platform {
  if (!current) throw new Error("No platform set: call setPlatform() at startup.");
  return current;
}

// Provider calls go through the platform's fetch. Modules that call providers shadow the global
// with this, so their request code reads like plain fetch.
export const fetch: Fetch = (input, init) => platform().fetch(input, init);
