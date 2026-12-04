import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";

// The app's own native plugin (ios/App/App/KrackLoopNative.swift): the iOS keychain for API keys,
// files in Application Support, streaming HTTP outside the web view, and keeping the screen awake.

export type HttpHead = { status: number; statusText: string; headers: Record<string, string> };
export type HttpChunk = { id: string; data: string };
export type HttpEnd = { id: string; error?: string };

export interface KrackLoopNative {
  keychainGet(options: { name: string }): Promise<{ value: string | null }>;
  keychainSet(options: { name: string; value: string }): Promise<void>;
  keychainDelete(options: { name: string }): Promise<void>;

  fileRead(options: { name: string }): Promise<{ text: string | null }>;
  fileWrite(options: { name: string; text: string }): Promise<void>;

  /** Resolves with the response head; the body follows as httpChunk events, then httpEnd. */
  httpRequest(options: { id: string; url: string; method: string; headers: Record<string, string>; body: string | null }): Promise<HttpHead>;
  httpCancel(options: { id: string }): Promise<void>;
  addListener(event: "httpChunk", listener: (chunk: HttpChunk) => void): Promise<PluginListenerHandle>;
  addListener(event: "httpEnd", listener: (end: HttpEnd) => void): Promise<PluginListenerHandle>;

  keepAwake(options: { on: boolean }): Promise<void>;
}

export const Native = registerPlugin<KrackLoopNative>("KrackLoopNative");

// Binary crosses the bridge as base64.
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
