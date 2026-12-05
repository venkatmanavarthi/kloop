import { app, safeStorage } from "electron";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Platform } from "../core/platform";
import { KEY_ENV, type KeyName } from "../core/settings";
import { chatgptStatus, chatgptToken } from "./chatgpt";

// The desktop platform: app data in userData, API keys encrypted with the OS keychain (safeStorage)
// before they touch disk, and keys from environment variables as a fallback.

const file = (name: string) => join(app.getPath("userData"), name);

async function read(name: string): Promise<string | null> {
  try {
    return await readFile(file(name), "utf8");
  } catch {
    return null;
  }
}

// Writes go to a temp file first, so a crash never leaves a truncated file.
async function write(name: string, text: string) {
  await writeFile(`${file(name)}.tmp`, text);
  await rename(`${file(name)}.tmp`, file(name));
}

const KEYS = "keys.json";

async function storedKeys(): Promise<Partial<Record<KeyName, string>>> {
  try {
    return JSON.parse((await read(KEYS)) ?? "{}");
  } catch {
    return {};
  }
}

export const electronPlatform: Platform = {
  fetch: (input, init) => globalThis.fetch(input, init),
  chatgpt: { token: chatgptToken, status: chatgptStatus },
  read,
  write,

  async getKey(name) {
    const saved = (await storedKeys())[name];
    if (saved && safeStorage.isEncryptionAvailable()) {
      try {
        return safeStorage.decryptString(Buffer.from(saved, "base64"));
      } catch {
        // Encrypted on another machine or user account: fall through to the environment.
      }
    }
    return process.env[KEY_ENV[name]] || null;
  },

  async keyState(name) {
    return (await storedKeys())[name] ? "saved" : process.env[KEY_ENV[name]] ? "environment" : "missing";
  },

  async setKey(name, value) {
    const keys = await storedKeys();
    if (!value) delete keys[name];
    else {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("This system can't store keys securely.");
      keys[name] = safeStorage.encryptString(value).toString("base64");
    }
    await write(KEYS, JSON.stringify(keys));
  },
};
