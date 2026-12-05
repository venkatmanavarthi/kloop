import { app, safeStorage, shell } from "electron";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { ChatGptStatus } from "../core/platform";

// Sign in with ChatGPT, for open-source apps (developers.openai.com/siwc/token-sharing-open-source):
// the candidate signs in once in their browser and the interviewer then runs on their ChatGPT Plus or
// Pro plan, with no API key. It's OAuth with PKCE and a loopback callback. The first sign-in also
// registers this install as a client and returns its own client ID, which is kept for later sign-ins.
// Tokens never leave this process except to OpenAI.

const ISSUER = "https://auth.openai.com";
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const RESOURCE = "https://api.openai.com/v1";
const SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const AGENT_NAME = "KrackLoop";
export const MANAGE_USAGE_URL = "https://chatgpt.com/settings/usage";

// Refresh errors that mean the refresh token is gone for good: sign in again.
const TERMINAL = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);

type Tokens = {
  sub: string;
  email: string | null;
  idToken: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes: string[];
  welcomed?: boolean;
};

// The host ID and issued client ID outlive a sign-out, so signing back in reuses the registration.
type Stored = { hostId: string; clientId: string | null; tokens: string | null };

const FILE = () => join(app.getPath("userData"), "chatgpt.json");

async function load(): Promise<Stored> {
  try {
    const stored = JSON.parse(await readFile(FILE(), "utf8")) as Stored;
    if (stored.hostId) return stored;
  } catch {}
  return { hostId: `urn:uuid:${randomUUID()}`, clientId: null, tokens: null };
}

// Atomic and owner-only, as OpenAI asks of credential files.
async function save(stored: Stored) {
  await writeFile(`${FILE()}.tmp`, JSON.stringify(stored), { mode: 0o600 });
  await rename(`${FILE()}.tmp`, FILE());
}

function decrypt(stored: Stored): Tokens | null {
  if (!stored.tokens || !safeStorage.isEncryptionAvailable()) return null;
  try {
    return JSON.parse(safeStorage.decryptString(Buffer.from(stored.tokens, "base64")));
  } catch {
    return null; // Encrypted on another machine or account.
  }
}

async function saveTokens(stored: Stored, tokens: Tokens | null) {
  if (tokens && !safeStorage.isEncryptionAvailable()) throw new Error("This system can't store your sign-in securely.");
  stored.tokens = tokens ? safeStorage.encryptString(JSON.stringify(tokens)).toString("base64") : null;
  await save(stored);
}

const base64url = (data: Buffer) => data.toString("base64url");

function claims(jwt: string): Record<string, unknown> {
  try {
    return JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8"));
  } catch {
    return {};
  }
}

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
};

async function tokenRequest(form: Record<string, string>): Promise<TokenResponse & { status: number }> {
  const res = await fetch(TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  });
  const json = (await res.json().catch(() => ({}))) as TokenResponse;
  return { ...json, status: res.status };
}

// ───────────────────────── Status ─────────────────────────

export async function chatgptStatus(): Promise<ChatGptStatus> {
  const tokens = decrypt(await load());
  return tokens ? { signedIn: true, email: tokens.email, welcomed: tokens.welcomed === true } : { signedIn: false, email: null, welcomed: false };
}

// The one-time "You're using your ChatGPT plan" notice has been seen.
export async function markWelcomed() {
  const stored = await load();
  const tokens = decrypt(stored);
  if (tokens && !tokens.welcomed) await saveTokens(stored, { ...tokens, welcomed: true });
}

// ───────────────────────── Sign in ─────────────────────────

let pending: { server: Server; timer: NodeJS.Timeout; reject: (error: Error) => void } | null = null;

// Ends an unfinished sign-in, say because the browser tab was closed and the candidate tried again.
function cancelPending() {
  if (!pending) return;
  clearTimeout(pending.timer);
  pending.server.close();
  pending.reject(new Error("Sign-in was cancelled."));
  pending = null;
}

// Prefers the port the example in OpenAI's docs uses; any free port works, only the port may vary.
function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      if (error.code !== "EADDRINUSE") return reject(error);
      server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
    };
    server.once("error", onError);
    server.listen(1455, "127.0.0.1", () => {
      server.off("error", onError);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

const PAGE = (text: string) =>
  `<!doctype html><meta charset="utf-8"><title>KrackLoop</title><body style="font:16px system-ui;background:#0a0a0a;color:#f5f5f5;display:grid;place-items:center;height:100vh;margin:0"><p>${text}</p></body>`;

/** Opens the browser to sign in and resolves once the candidate is signed in. */
export async function signIn(): Promise<ChatGptStatus> {
  cancelPending();
  const stored = await load();
  await save(stored); // Keeps the host ID stable from the first attempt on.
  const previous = decrypt(stored);
  const registering = !stored.clientId;
  const clientId = stored.clientId ?? "dynamic_agent_client";

  const verifier = base64url(randomBytes(32));
  const state = base64url(randomBytes(16));
  const nonce = base64url(randomBytes(16));

  const server = createServer();
  const port = await listen(server);
  const redirectUri = `http://127.0.0.1:${port}/auth/callback`;

  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: SCOPE,
    resource: RESOURCE,
    state,
    nonce,
    code_challenge: base64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
    ext_agent_host_id: stored.hostId,
  });
  if (registering) params.set("agent_name_hint", AGENT_NAME);
  else if (previous?.idToken) params.set("id_token_hint", previous.idToken);

  const callback = new Promise<{ code: string; clientId: string }>((resolve, reject) => {
    const timer = setTimeout(cancelPending, 10 * 60_000);
    pending = { server, timer, reject };
    server.on("request", (req, res) => {
      const url = new URL(req.url ?? "/", redirectUri);
      if (url.pathname !== "/auth/callback") {
        res.writeHead(404).end();
        return;
      }
      const finish = (error: Error | null, page: string, value?: { code: string; clientId: string }) => {
        res.writeHead(error ? 400 : 200, { "Content-Type": "text/html; charset=utf-8" }).end(PAGE(page));
        clearTimeout(timer);
        server.close();
        pending = null;
        if (error) reject(error);
        else resolve(value!);
      };
      if (url.searchParams.get("state") !== state) {
        res.writeHead(400).end(PAGE("This sign-in link is out of date. Start again from KrackLoop."));
        return; // Not ours: keep waiting for the real callback.
      }
      const error = url.searchParams.get("error");
      if (error) return finish(new Error(error === "access_denied" ? "Sign-in was cancelled." : `ChatGPT sign-in failed: ${error}`), "Sign-in didn't finish. You can close this tab.");
      const code = url.searchParams.get("code");
      const issued = url.searchParams.get("client_id");
      if (!code) return finish(new Error("ChatGPT sign-in didn't return a code. Try again."), "Sign-in didn't finish. You can close this tab.");
      if (registering && !issued) return finish(new Error("ChatGPT didn't finish registering KrackLoop. Try again."), "Sign-in didn't finish. You can close this tab.");
      if (!registering && issued && issued !== clientId) return finish(new Error("ChatGPT returned a different app registration. Try again."), "Sign-in didn't finish. You can close this tab.");
      finish(null, "Signed in. You can close this tab and go back to KrackLoop.", { code, clientId: issued ?? clientId });
    });
  });

  try {
    await shell.openExternal(`${AUTHORIZE}?${params}`);
  } catch (error) {
    cancelPending();
    throw error;
  }
  const result = await callback;
  // Keep the registration even if the exchange below fails, so the next attempt doesn't register again.
  if (registering) {
    stored.clientId = result.clientId;
    await save(stored);
  }

  const token = await tokenRequest({
    grant_type: "authorization_code",
    client_id: result.clientId,
    code: result.code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    resource: RESOURCE,
  });
  if (token.status !== 200 || !token.access_token || !token.refresh_token || !token.id_token)
    throw new Error(`ChatGPT sign-in failed${token.error ? `: ${token.error_description ?? token.error}` : ""}. Try again.`);

  // The ID token came straight from OpenAI's token endpoint over TLS, so its claims are checked here
  // without re-verifying the signature.
  const id = claims(token.id_token);
  const audience = Array.isArray(id.aud) ? id.aud : [id.aud];
  if (id.iss !== ISSUER || !audience.includes(result.clientId) || id.nonce !== nonce || typeof id.sub !== "string" || Number(id.exp) * 1000 < Date.now())
    throw new Error("ChatGPT's sign-in reply didn't check out. Try again.");
  const scopes = (token.scope ?? "").split(" ").filter(Boolean);
  if (!scopes.includes(PLAN_SCOPE)) throw new Error("ChatGPT didn't allow KrackLoop to use your plan. Sign in again and approve access.");

  stored.clientId = result.clientId;
  await saveTokens(stored, {
    sub: id.sub,
    email: typeof id.email === "string" ? id.email : null,
    idToken: token.id_token,
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: Date.now() + (token.expires_in ?? 3600) * 1000,
    scopes,
    welcomed: previous?.sub === id.sub && previous.welcomed,
  });
  return chatgptStatus();
}

export async function signOut(): Promise<ChatGptStatus> {
  cancelPending();
  const stored = await load();
  const tokens = decrypt(stored);
  if (tokens && stored.clientId) {
    // Best effort: signing out locally shouldn't fail because OpenAI couldn't be reached.
    try {
      const discovery = (await (await fetch(`${ISSUER}/.well-known/openid-configuration`)).json()) as { revocation_endpoint?: string };
      if (discovery.revocation_endpoint)
        await fetch(discovery.revocation_endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: tokens.refreshToken, token_type_hint: "refresh_token", client_id: stored.clientId }),
        });
    } catch {}
  }
  await saveTokens(stored, null);
  return chatgptStatus();
}

// ───────────────────────── Access tokens ─────────────────────────

// Refresh tokens rotate, so only one refresh runs at a time.
let refreshing: Promise<string> | null = null;

async function refresh(): Promise<string> {
  const stored = await load();
  const tokens = decrypt(stored);
  if (!tokens || !stored.clientId) throw new Error("Sign in with ChatGPT in Settings.");
  const token = await tokenRequest({
    grant_type: "refresh_token",
    client_id: stored.clientId,
    refresh_token: tokens.refreshToken,
    resource: RESOURCE,
  });
  if (token.status !== 200 || !token.access_token) {
    if (token.error && TERMINAL.has(token.error)) {
      await saveTokens(stored, null);
      throw new Error("Your ChatGPT sign-in has expired. Sign in again in Settings.");
    }
    throw new Error(`Couldn't renew your ChatGPT sign-in${token.error ? ` (${token.error})` : ""}. Try again in a moment.`);
  }
  await saveTokens(stored, {
    ...tokens,
    accessToken: token.access_token,
    refreshToken: token.refresh_token ?? tokens.refreshToken,
    idToken: token.id_token ?? tokens.idToken,
    expiresAt: Date.now() + (token.expires_in ?? 3600) * 1000,
    scopes: token.scope ? token.scope.split(" ").filter(Boolean) : tokens.scopes,
  });
  return token.access_token;
}

/** A current access token, renewed when it's about to expire or when `force` is set. */
export async function chatgptToken(force = false): Promise<string> {
  if (refreshing) return refreshing;
  const tokens = decrypt(await load());
  if (!tokens) throw new Error("Sign in with ChatGPT in Settings.");
  if (!force && tokens.expiresAt - Date.now() > 2 * 60_000) return tokens.accessToken;
  refreshing = refresh().finally(() => (refreshing = null));
  return refreshing;
}
