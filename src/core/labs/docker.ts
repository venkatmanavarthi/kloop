import { existsSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";

// A small client for the Docker Engine API, spoken over the local socket (or named pipe on Windows).
// Using the API directly instead of the docker CLI or node-pty means no native modules: the main
// process stays one bundled file, and interactive terminals are TTYs inside the container itself.

const API = "/v1.41"; // Docker 20.10+; newer engines accept older API versions.

/** Where the engine listens: DOCKER_HOST if it names a socket, else the usual places. */
export function socketPath(): string | null {
  const host = process.env.DOCKER_HOST;
  if (host?.startsWith("unix://")) return host.slice("unix://".length);
  if (host?.startsWith("npipe://")) return host.slice("npipe:".length).replace(/\//g, "\\");
  if (process.platform === "win32") return "\\\\.\\pipe\\docker_engine";
  const home = homedir();
  const candidates = [
    "/var/run/docker.sock",
    join(home, ".docker/run/docker.sock"), // Docker Desktop (macOS)
    join(home, ".docker/desktop/docker.sock"), // Docker Desktop (Linux)
    join(home, ".orbstack/run/docker.sock"),
    join(home, ".colima/default/docker.sock"),
    join(home, ".rd/docker.sock"), // Rancher Desktop
  ];
  return candidates.find((path) => existsSync(path)) ?? null;
}

export class DockerError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

type Reply = { status: number; body: Buffer };

function open(method: string, path: string, body?: unknown, headers: Record<string, string> = {}, timeoutMs = 30_000) {
  const socket = socketPath();
  if (!socket) throw new DockerError("Docker isn't installed, or its socket wasn't found.");
  const payload = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
  const req = httpRequest({
    socketPath: socket,
    method,
    path: API + path,
    timeout: timeoutMs,
    headers: {
      Host: "docker",
      ...(payload ? { "Content-Type": "application/json", "Content-Length": String(payload.length) } : {}),
      ...headers,
    },
  });
  req.on("timeout", () => req.destroy(new DockerError("Docker didn't answer in time.")));
  if (payload) req.write(payload);
  return req;
}

/** One request; the whole reply is read into memory. */
function call(method: string, path: string, body?: unknown, headers?: Record<string, string>, timeoutMs?: number): Promise<Reply> {
  return new Promise((resolve, reject) => {
    let req;
    try {
      req = open(method, path, body, headers, timeoutMs);
    } catch (error) {
      return reject(error);
    }
    req.on("error", (error: NodeJS.ErrnoException) =>
      reject(error instanceof DockerError ? error : new DockerError(error.code === "ENOENT" || error.code === "ECONNREFUSED" ? "Docker isn't running." : error.message)),
    );
    req.on("response", (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.end();
  });
}

async function json<T>(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T> {
  const reply = await call(method, path, body, undefined, timeoutMs);
  if (reply.status >= 400) {
    let message = reply.body.toString();
    try {
      message = (JSON.parse(message) as { message?: string }).message ?? message;
    } catch {}
    throw new DockerError(message.trim() || `Docker answered ${reply.status}.`, reply.status);
  }
  return (reply.body.length ? JSON.parse(reply.body.toString()) : undefined) as T;
}

// ───────────────────────── Engine ─────────────────────────

export type EngineInfo = { version: string; memory: number; cpus: number; os: string; arch: string };

export async function info(): Promise<EngineInfo> {
  const [version, info] = await Promise.all([
    json<{ Version: string }>("GET", "/version", undefined, 5000),
    json<{ MemTotal: number; NCPU: number; OperatingSystem: string; Architecture: string }>("GET", "/info", undefined, 5000),
  ]);
  return { version: version.Version, memory: info.MemTotal, cpus: info.NCPU, os: info.OperatingSystem, arch: info.Architecture };
}

// ───────────────────────── Images ─────────────────────────

export async function hasImage(ref: string): Promise<boolean> {
  const reply = await call("GET", `/images/${encodeURIComponent(ref)}/json`);
  return reply.status === 200;
}

/** Pulls an image; onProgress gets a 0..1 estimate and a status line as layers download. */
export function pull(ref: string, onProgress: (fraction: number, status: string) => void): Promise<void> {
  const [name, tag = "latest"] = ref.split(/:(?=[^/]+$)/);
  return new Promise((resolve, reject) => {
    const req = open("POST", `/images/create?fromImage=${encodeURIComponent(name!)}&tag=${encodeURIComponent(tag)}`, undefined, {}, 0);
    req.on("error", (error) => reject(error instanceof DockerError ? error : new DockerError(error.message)));
    req.on("response", (res: IncomingMessage) => {
      const layers = new Map<string, { current: number; total: number }>();
      let buffered = "";
      let failure: string | null = null;
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buffered += chunk;
        const lines = buffered.split("\n");
        buffered = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const event = JSON.parse(line) as { id?: string; status?: string; error?: string; progressDetail?: { current?: number; total?: number } };
            if (event.error) failure = event.error;
            if (event.id && event.progressDetail?.total) layers.set(event.id, { current: event.progressDetail.current ?? 0, total: event.progressDetail.total });
            if (event.id && /complete|already exists/i.test(event.status ?? "")) {
              const layer = layers.get(event.id);
              if (layer) layer.current = layer.total;
            }
            let current = 0;
            let total = 0;
            for (const layer of layers.values()) {
              current += layer.current;
              total += layer.total;
            }
            onProgress(total ? current / total : 0, event.status ?? "");
          } catch {}
        }
      });
      res.on("end", () => {
        if (res.statusCode && res.statusCode >= 400) reject(new DockerError(`Couldn't download ${ref}.`, res.statusCode));
        else if (failure) reject(new DockerError(failure));
        else resolve();
      });
    });
    req.end();
  });
}

// ───────────────────────── Containers ─────────────────────────

export type ContainerSpec = {
  name: string;
  image: string;
  workdir: string;
  labels: Record<string, string>;
  env?: string[];
  memoryBytes?: number;
  privileged?: boolean;
  pidsLimit?: number;
};

export type ContainerState = { id: string; running: boolean; labels: Record<string, string> };

export async function inspect(name: string): Promise<ContainerState | null> {
  const reply = await call("GET", `/containers/${encodeURIComponent(name)}/json`);
  if (reply.status === 404) return null;
  if (reply.status >= 400) throw new DockerError(reply.body.toString(), reply.status);
  const c = JSON.parse(reply.body.toString()) as { Id: string; State: { Running: boolean }; Config: { Labels: Record<string, string> | null } };
  return { id: c.Id, running: c.State.Running, labels: c.Config.Labels ?? {} };
}

/** Creates and starts a long-lived container that idles until it's exec'd into. */
export async function run(spec: ContainerSpec): Promise<string> {
  const { Id } = await json<{ Id: string }>("POST", `/containers/create?name=${encodeURIComponent(spec.name)}`, {
    Image: spec.image,
    // A lab container just stays up for exec and the terminal, whatever the image's own entrypoint
    // (k3s's is k3s itself; dind's starts a daemon). boot.sh starts the lab's services instead.
    Entrypoint: ["sleep"],
    Cmd: ["infinity"],
    WorkingDir: spec.workdir,
    Labels: spec.labels,
    Env: ["TERM=xterm-256color", "LANG=C.UTF-8", ...(spec.env ?? [])],
    Hostname: "lab",
    HostConfig: {
      Init: true, // so `sleep` exits on stop instead of waiting out the timeout
      Memory: spec.memoryBytes ?? 1024 * 1024 * 1024,
      PidsLimit: spec.pidsLimit ?? 512,
      Privileged: spec.privileged ?? false,
    },
  });
  await start(Id);
  return Id;
}

export async function start(id: string) {
  const reply = await call("POST", `/containers/${id}/start`);
  if (reply.status >= 400 && reply.status !== 304) throw new DockerError(reply.body.toString(), reply.status);
}

/** Asks the container to stop; doesn't wait for it (used on quit, where nothing may wait). */
export function stop(name: string) {
  try {
    open("POST", `/containers/${encodeURIComponent(name)}/stop?t=1`).on("error", () => {}).end();
  } catch {}
}

export async function remove(name: string) {
  const reply = await call("DELETE", `/containers/${encodeURIComponent(name)}?force=true&v=true`);
  if (reply.status >= 400 && reply.status !== 404) throw new DockerError(reply.body.toString(), reply.status);
}

// ───────────────────────── Exec ─────────────────────────

export type ExecResult = { code: number; stdout: string; stderr: string; timedOut: boolean };

/** Non-TTY output arrives as frames: an 8-byte header (stream, 0, 0, 0, size as uint32 BE), then the bytes. */
function demux(data: Buffer) {
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let at = 0;
  while (at + 8 <= data.length) {
    const kind = data[at];
    const size = data.readUInt32BE(at + 4);
    const frame = data.subarray(at + 8, at + 8 + size);
    (kind === 2 ? err : out).push(frame);
    at += 8 + size;
  }
  return { stdout: Buffer.concat(out), stderr: Buffer.concat(err) };
}

/** Runs a command to completion and returns its output and exit code. */
export async function exec(
  id: string,
  cmd: string[],
  options: { env?: string[]; workdir?: string; user?: string; timeoutMs?: number; maxBytes?: number } = {},
): Promise<ExecResult> {
  const { Id: execId } = await json<{ Id: string }>("POST", `/containers/${id}/exec`, {
    Cmd: cmd,
    Env: options.env,
    WorkingDir: options.workdir,
    User: options.user,
    AttachStdout: true,
    AttachStderr: true,
  });
  const timeoutMs = options.timeoutMs ?? 60_000;
  let timedOut = false;
  let reply: Reply;
  try {
    reply = await call("POST", `/exec/${execId}/start`, { Detach: false, Tty: false }, undefined, timeoutMs);
  } catch (error) {
    if (!(error instanceof DockerError) || !/in time/.test(error.message)) throw error;
    timedOut = true;
    reply = { status: 200, body: Buffer.alloc(0) };
  }
  const { stdout, stderr } = demux(reply.body);
  const { ExitCode } = await json<{ ExitCode: number | null }>("GET", `/exec/${execId}/json`);
  const max = options.maxBytes ?? 64_000;
  return {
    code: timedOut ? 124 : (ExitCode ?? 1),
    stdout: stdout.subarray(0, max).toString(),
    stderr: stderr.subarray(0, max).toString(),
    timedOut,
  };
}

export type Shell = {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  close(): void;
};

/** An interactive TTY in the container: the exec's stream is hijacked from the HTTP connection. */
export async function shell(
  id: string,
  cmd: string[],
  size: { cols: number; rows: number },
  onData: (data: string) => void,
  onExit: () => void,
  options: { workdir?: string; env?: string[] } = {},
): Promise<Shell> {
  const { Id: execId } = await json<{ Id: string }>("POST", `/containers/${id}/exec`, {
    Cmd: cmd,
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: true,
    WorkingDir: options.workdir,
    Env: options.env,
  });
  const stream = await new Promise<Duplex>((resolve, reject) => {
    const req = open("POST", `/exec/${execId}/start`, { Detach: false, Tty: true, ConsoleSize: [size.rows, size.cols] }, { Connection: "Upgrade", Upgrade: "tcp" }, 0);
    req.on("upgrade", (_res, socket: Duplex, head: Buffer) => {
      if (head.length) onData(head.toString());
      resolve(socket);
    });
    req.on("response", (res: IncomingMessage) => reject(new DockerError(`Couldn't open a terminal (${res.statusCode}).`, res.statusCode)));
    req.on("error", reject);
    req.end();
  });
  const decoder = new TextDecoder();
  stream.on("data", (chunk: Buffer) => onData(decoder.decode(chunk, { stream: true })));
  stream.on("close", onExit);
  stream.on("error", () => {});
  const resize = (cols: number, rows: number) => {
    call("POST", `/exec/${execId}/resize?h=${rows}&w=${cols}`).catch(() => {});
  };
  return {
    write: (data) => stream.write(data),
    resize,
    close: () => stream.destroy(),
  };
}

// ───────────────────────── Files ─────────────────────────

export type TarEntry = { path: string; content: Buffer | string; mode?: number };

/** A ustar archive: enough for copying lab files in (paths up to 255 bytes, no links). */
export function tar(entries: TarEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content);
    const header = Buffer.alloc(512);
    let name = entry.path.replace(/^\/+/, "");
    let prefix = "";
    if (Buffer.byteLength(name) > 100) {
      const cut = name.lastIndexOf("/", 155);
      prefix = name.slice(0, cut);
      name = name.slice(cut + 1);
    }
    header.write(name, 0, 100);
    header.write(((entry.mode ?? 0o644) & 0o7777).toString(8).padStart(7, "0") + "\0", 100);
    header.write("0000000\0", 108); // uid
    header.write("0000000\0", 116); // gid
    header.write(data.length.toString(8).padStart(11, "0") + "\0", 124);
    header.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, "0") + "\0", 136);
    header.write("        ", 148); // checksum placeholder
    header.write("0", 156); // regular file
    header.write("ustar\0" + "00", 257);
    header.write(prefix, 345, 155);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

/** Extracts the archive into `dir` in the container (which must exist). */
export async function putFiles(id: string, dir: string, entries: TarEntry[]) {
  const reply = await call("PUT", `/containers/${id}/archive?path=${encodeURIComponent(dir)}`, tar(entries), {
    "Content-Type": "application/x-tar",
  });
  if (reply.status >= 400) throw new DockerError(reply.body.toString() || "Couldn't save the file.", reply.status);
}
