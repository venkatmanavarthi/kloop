import type { KeyName } from "./settings";

// What the interviewer, models, speech, settings and sessions need from the machine they run on.
// The desktop app backs it with Node files, the OS keychain via safeStorage and Node's fetch
// (src/main/platform.ts). Nothing in src/core imports Electron directly. (The iOS app is native
// SwiftUI in ios/ and has its own Swift port of this core.)

export type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type KeyState = "saved" | "environment" | "missing";

/** Whether the candidate has signed in with ChatGPT (desktop only). */
export type ChatGptStatus = { signedIn: boolean; email: string | null; welcomed: boolean };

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
  /** Sign in with ChatGPT, where the platform offers it: a current access token (renewed when
   * `force` is set) and the sign-in state. */
  chatgpt?: { token(force?: boolean): Promise<string>; status(): Promise<ChatGptStatus> };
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
