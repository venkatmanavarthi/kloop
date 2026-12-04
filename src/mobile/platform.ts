import type { Platform } from "../core/platform";
import { nativeFetch } from "./fetch";
import { Native } from "./native";

// The iOS and iPadOS platform: keys in the keychain (this device only, never synced or backed up),
// app data in Application Support, provider calls through native HTTP. There's no environment to
// take keys from, so a key is either saved or missing.
export const mobilePlatform: Platform = {
  fetch: nativeFetch,
  read: async (name) => (await Native.fileRead({ name })).text,
  write: (name, text) => Native.fileWrite({ name, text }),
  getKey: async (name) => (await Native.keychainGet({ name })).value || null,
  keyState: async (name) => ((await Native.keychainGet({ name })).value ? "saved" : "missing"),
  setKey: (name, value) => (value ? Native.keychainSet({ name, value }) : Native.keychainDelete({ name })),
};
