import { posix } from "node:path";
import { stream, type Message } from "../models";
import { platform } from "../platform";
import { loadLabs, view, type Lab, type LabView } from "./catalog";
import * as docker from "./docker";
import * as remote from "./remote";

// Runs labs: one container per lab, put into the broken state of the step the learner is on.
// A step's Check runs its check script; the next step unlocks only once it passes. Progress is a
// small file in app data, so it works offline and survives restarts. The container is the source
// of truth for the learner's files; the editor reads and writes through Docker.

const LABEL = "com.krackloop.lab";
const FILE = "labs.json";
const OUTPUT_MAX = 6000;
const TERMINAL_TAIL = 4000;

export type Progress = {
  version: number;
  /** Index of the step the learner is on. */
  step: number;
  /** Whether that step's check has passed (the next step is unlocked). */
  passed: boolean;
  completed: boolean;
  /** Failed checks on the current step, so hints and the solution can open up as they struggle. */
  attempts: number;
  containerId?: string;
  startedAt: number;
  updatedAt: number;
};

export type LabEntry = LabView & { progress: Progress | null };
export type DockerStatus =
  | { state: "missing"; message: string }
  | { state: "stopped"; message: string }
  | { state: "ready"; version: string; memory: number; cpus: number; lowMemory: boolean };
export type CheckResult = { passed: boolean; output: string; progress: Progress };
export type OpenEvent = { type: "status"; text: string; fraction?: number };
export type FileEntry = { path: string; size: number };

/** Where labs come from: downloaded from a URL into a cache folder, or (to write labs) a local folder. */
export type LabsSource = { kind: "remote"; url: string; cache: string } | { kind: "dir"; dir: string };
/** How the download is going, for the catalog page. */
export type SourceStatus = { syncing: boolean; error: string | null; local: boolean };

let source: LabsSource | null = null;
let cache: Promise<{ labs: Lab[]; errors: string[] }> | null = null;
let syncing: Promise<void> | null = null;
let syncError: string | null = null;
let syncErrors: string[] = [];
let lastSync = 0;
let onChange = () => {};
const RESYNC_MS = 15 * 60 * 1000;

export function setLabsSource(next: LabsSource, changed: () => void) {
  source = next;
  onChange = changed;
  cache = null;
}

const labs = () =>
  (cache ??= !source
    ? Promise.resolve({ labs: [], errors: [] })
    : source.kind === "dir"
      ? loadLabs(source.dir)
      : remote.loadCached(source.cache));

/** Downloads new and updated labs. Runs once at a time; the page hears about it through onChange. */
export function refreshLabs(): Promise<void> {
  if (source?.kind !== "remote") return Promise.resolve();
  const { url, cache: dir } = source;
  syncing ??= remote
    .sync(url, dir)
    .then(({ errors }) => {
      syncError = null;
      syncErrors = errors;
    })
    .catch((error) => {
      syncError = error instanceof Error ? error.message : String(error);
      syncErrors = [];
    })
    .finally(() => {
      lastSync = Date.now();
      cache = null;
      syncing = null;
      onChange();
    });
  return syncing;
}

async function lab(id: string): Promise<Lab> {
  const found = (await labs()).labs.find((l) => l.id === id);
  if (!found) throw new Error("That lab isn't available.");
  return found;
}

// ───────────────────────── Progress ─────────────────────────

async function loadProgress(): Promise<Record<string, Progress>> {
  try {
    const saved = JSON.parse((await platform().read(FILE)) ?? "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

let writes: Promise<unknown> = Promise.resolve();
function saveProgress(id: string, next: Progress | null): Promise<void> {
  const write = writes.then(async () => {
    const all = await loadProgress();
    if (next) all[id] = next;
    else delete all[id];
    await platform().write(FILE, JSON.stringify(all));
  });
  writes = write.catch(() => {});
  return write;
}

// One operation at a time per lab, so a Check can't run while the container is being rebuilt.
const locks = new Map<string, Promise<unknown>>();
function locked<T>(id: string, work: () => Promise<T>): Promise<T> {
  const next = (locks.get(id) ?? Promise.resolve()).then(work, work);
  locks.set(id, next.catch(() => {}));
  return next;
}

// ───────────────────────── Catalog and Docker ─────────────────────────

export async function catalog(): Promise<{ labs: LabEntry[]; errors: string[]; source: SourceStatus }> {
  if (source?.kind === "remote" && !syncing && Date.now() - lastSync > RESYNC_MS) {
    const pending = refreshLabs();
    // Nothing downloaded yet: wait for the first download rather than show an empty page.
    if (!(await labs()).labs.length) await pending;
  }
  const [{ labs: all, errors }, progress] = await Promise.all([labs(), loadProgress()]);
  return {
    labs: all.map((l) => ({ ...view(l), progress: progress[l.id] ?? null })),
    errors: [...errors, ...syncErrors],
    source: { syncing: syncing !== null, error: syncError, local: source?.kind === "dir" },
  };
}

export async function dockerStatus(): Promise<DockerStatus> {
  if (!docker.socketPath()) return { state: "missing", message: "Docker isn't installed." };
  try {
    const engine = await docker.info();
    return { state: "ready", version: engine.version, memory: engine.memory, cpus: engine.cpus, lowMemory: engine.memory < 3.5 * 1024 ** 3 };
  } catch (error) {
    return { state: "stopped", message: error instanceof Error ? error.message : String(error) };
  }
}

// ───────────────────────── Containers ─────────────────────────

const containerName = (l: Lab) => `krackloop-lab-${l.id}`;
const env = (l: Lab) => [`LAB_DIR=${l.workdir}`];

async function script(l: Lab, id: string, body: string, what: string) {
  if (!body.trim()) return;
  const result = await docker.exec(id, [l.shell, "-c", body], { workdir: l.workdir, env: env(l), timeoutMs: 180_000 });
  if (result.code !== 0)
    throw new Error(`The lab couldn't ${what} (exit ${result.code}). ${(result.stderr || result.stdout).trim().slice(-600)}`);
}

/** Starts the lab's own services (a Docker daemon, a cluster). They don't survive a container stop. */
async function boot(l: Lab, id: string, onEvent: (e: OpenEvent) => void = () => {}) {
  if (!l.boot.trim()) return;
  onEvent({ type: "status", text: "Starting the lab's services…" });
  await script(l, id, l.boot, "start its services");
}

/** Starts a stopped lab container again, and its services with it. */
async function restart(l: Lab, id: string, onEvent: (e: OpenEvent) => void = () => {}) {
  await docker.start(id);
  await boot(l, id, onEvent);
}

/** A fresh container in the broken state of `step`: setup, then every earlier step broken and solved. */
async function build(l: Lab, step: number, onEvent: (e: OpenEvent) => void): Promise<string> {
  if (!(await docker.hasImage(l.image))) {
    onEvent({ type: "status", text: `Downloading ${l.image}…`, fraction: 0 });
    await docker.pull(l.image, (fraction) => onEvent({ type: "status", text: `Downloading ${l.image}…`, fraction }));
  }
  onEvent({ type: "status", text: "Starting the lab…" });
  await docker.remove(containerName(l));
  const id = await docker.run({
    name: containerName(l),
    image: l.image,
    workdir: l.workdir,
    labels: { [LABEL]: l.id, [`${LABEL}.version`]: String(l.version) },
    memoryBytes: l.memoryMb * 1024 * 1024,
    pidsLimit: l.pidsLimit,
    privileged: l.privileged,
  });
  await boot(l, id, onEvent);
  await docker.exec(id, ["mkdir", "-p", l.workdir]);
  if (l.files.length) await docker.putFiles(id, l.workdir, l.files);
  await script(l, id, l.setup, "set up");
  for (let i = 0; i < step; i++) {
    onEvent({ type: "status", text: `Restoring step ${i + 1}…` });
    await script(l, id, l.steps[i]!.break, `prepare step ${i + 1}`);
    await script(l, id, l.steps[i]!.solution, `restore step ${i + 1}`);
  }
  onEvent({ type: "status", text: "Breaking something…" });
  await script(l, id, l.steps[step]!.break, `prepare step ${step + 1}`);
  return id;
}

/** The lab's container, running and in the right state, rebuilding it if it went missing. */
async function ensure(l: Lab, progress: Progress, onEvent: (e: OpenEvent) => void): Promise<Progress> {
  const existing = await docker.inspect(containerName(l));
  const ours = existing && existing.id === progress.containerId && existing.labels[`${LABEL}.version`] === String(l.version);
  if (ours) {
    if (!existing.running) await restart(l, existing.id, onEvent);
    return progress;
  }
  // Gone or replaced: rebuild to where the learner was. A passed step stays passed only if it's
  // the last one; otherwise they redo the fix (the container lost it).
  const containerId = await build(l, progress.step, onEvent);
  const next = { ...progress, containerId, passed: progress.completed, updatedAt: Date.now() };
  await saveProgress(l.id, next);
  return next;
}

async function current(labId: string): Promise<{ l: Lab; progress: Progress }> {
  const l = await lab(labId);
  const progress = (await loadProgress())[labId];
  if (!progress?.containerId) throw new Error("Start the lab first.");
  // A new version of the lab arrived while it was open: its steps may not line up any more.
  if (progress.version !== l.version) throw new Error("This lab was just updated. Go back to Labs and open it again to start the new version.");
  return { l, progress };
}

// ───────────────────────── Lab flow ─────────────────────────

// Labs opened since launch, whose containers are stopped on quit.
const started = new Set<Lab>();

export const openLab = (labId: string, onEvent: (e: OpenEvent) => void) =>
  locked(labId, async (): Promise<LabEntry> => {
    const l = await lab(labId);
    started.add(l);
    const saved = (await loadProgress())[labId];
    // Labs pin to the version they were started on; a newer version starts over.
    let progress: Progress =
      saved && saved.version === l.version && saved.step < l.steps.length
        ? saved
        : { version: l.version, step: 0, passed: false, completed: false, attempts: 0, startedAt: Date.now(), updatedAt: Date.now() };
    progress = await ensure(l, progress, onEvent);
    await saveProgress(labId, progress);
    return { ...view(l), progress };
  });

export const checkStep = (labId: string) =>
  locked(labId, async (): Promise<CheckResult> => {
    const { l, progress: before } = await current(labId);
    const progress = await ensure(l, before, () => {});
    const step = l.steps[progress.step]!;
    const result = await docker.exec(progress.containerId!, [l.shell, "-c", step.check], { workdir: l.workdir, env: env(l), timeoutMs: 120_000 });
    const passed = result.code === 0;
    const output = (result.timedOut ? "The check took too long, so it was stopped.\n" : "") + `${result.stdout}${result.stderr}`.trim().slice(-OUTPUT_MAX);
    const last = progress.step === l.steps.length - 1;
    const next: Progress = {
      ...progress,
      passed: progress.passed || passed,
      completed: progress.completed || (passed && last),
      attempts: passed ? progress.attempts : progress.attempts + 1,
      updatedAt: Date.now(),
    };
    await saveProgress(labId, next);
    return { passed, output, progress: next };
  });

/** Moves to the next step once the current one has passed, and breaks it. */
export const nextStep = (labId: string, onEvent: (e: OpenEvent) => void) =>
  locked(labId, async (): Promise<Progress> => {
    const { l, progress: before } = await current(labId);
    if (!before.passed) throw new Error("Pass this step's check first.");
    if (before.step >= l.steps.length - 1) return before;
    const step = before.step + 1;
    const existing = await docker.inspect(containerName(l));
    let containerId: string;
    if (existing && existing.id === before.containerId) {
      if (!existing.running) await restart(l, existing.id, onEvent);
      containerId = existing.id;
      onEvent({ type: "status", text: "Breaking something…" });
      await script(l, containerId, l.steps[step]!.break, `prepare step ${step + 1}`);
    } else {
      // The container (and the passed fix in it) is gone: replay, solving every step before this one.
      containerId = await build(l, step, onEvent);
    }
    const next: Progress = { ...before, containerId, step, passed: false, attempts: 0, updatedAt: Date.now() };
    await saveProgress(labId, next);
    return next;
  });

/** Puts the current step back to its broken state in a fresh container. */
export const resetStep = (labId: string, onEvent: (e: OpenEvent) => void) =>
  locked(labId, async (): Promise<Progress> => {
    const { l, progress } = await current(labId);
    closeShells(labId);
    const containerId = await build(l, progress.step, onEvent);
    const next: Progress = { ...progress, containerId, passed: false, completed: false, updatedAt: Date.now() };
    await saveProgress(labId, next);
    return next;
  });

/** Starts the lab over from step 1 and removes its container. */
export const restartLab = (labId: string) =>
  locked(labId, async () => {
    const l = await lab(labId);
    closeShells(labId);
    await docker.remove(containerName(l)).catch(() => {});
    await saveProgress(labId, null);
  });

/** One way to fix the current step. The page only offers it after a failed check. */
export async function solution(labId: string): Promise<string> {
  const { l, progress } = await current(labId);
  return l.steps[progress.step]!.solution.trim();
}

/** Stops the lab containers in use (on quit), keeping them and the learner's work in them;
 * opening the lab starts its container again. */
export async function stopAll() {
  closeShells();
  for (const l of started) docker.stop(containerName(l));
}

// ───────────────────────── Files ─────────────────────────

const SKIP = [".git", ".venv", "venv", "node_modules", "__pycache__", ".mypy_cache", ".pytest_cache", "vendor"];

const inside = (l: Lab, path: string) => posix.resolve(l.workdir, path);

export async function listFiles(labId: string): Promise<FileEntry[]> {
  const { l, progress } = await current(labId);
  const prune = SKIP.flatMap((name, i) => (i ? ["-o", "-name", name] : ["-name", name]));
  const result = await docker.exec(
    progress.containerId!,
    // stat rather than find -printf: Alpine and BusyBox images (Docker, k3s) only have the POSIX find.
    ["find", l.workdir, "-xdev", "(", ...prune, ")", "-prune", "-o", "-type", "f", "-size", "-1024k", "-exec", "stat", "-c", "%s %n", "{}", "+"],
    { timeoutMs: 10_000, maxBytes: 400_000 },
  );
  const prefix = l.workdir.endsWith("/") ? l.workdir : `${l.workdir}/`;
  return result.stdout
    .split("\n")
    .filter(Boolean)
    .slice(0, 2000)
    .map((line) => {
      const space = line.indexOf(" ");
      const full = line.slice(space + 1);
      return { path: full.startsWith(prefix) ? full.slice(prefix.length) : full, size: Number(line.slice(0, space)) };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

export async function readLabFile(labId: string, path: string): Promise<{ text: string; binary: boolean }> {
  const { l, progress } = await current(labId);
  const result = await docker.exec(progress.containerId!, ["cat", "--", inside(l, path)], { timeoutMs: 10_000, maxBytes: 1024 * 1024 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Couldn't open that file.");
  return result.stdout.includes("\0") ? { text: "", binary: true } : { text: result.stdout, binary: false };
}

export async function writeLabFile(labId: string, path: string, text: string) {
  const { l, progress } = await current(labId);
  const full = inside(l, path);
  if (Buffer.byteLength(text) > 1024 * 1024) throw new Error("That file is too big to save from the editor.");
  // Keep the file's mode (an executable script stays executable).
  const stat = await docker.exec(progress.containerId!, ["stat", "-c", "%a", full], { timeoutMs: 5000 });
  const mode = stat.code === 0 ? parseInt(stat.stdout.trim(), 8) : 0o644;
  await docker.exec(progress.containerId!, ["mkdir", "-p", posix.dirname(full)], { timeoutMs: 5000 });
  await docker.putFiles(progress.containerId!, posix.dirname(full), [{ path: posix.basename(full), content: text, mode }]);
}

// ───────────────────────── Terminal ─────────────────────────

type Open = { labId: string; shell: docker.Shell; tail: string };
const shells = new Map<string, Open>();

function closeShells(labId?: string) {
  for (const [id, open] of shells) {
    if (labId && open.labId !== labId) continue;
    open.shell.close();
    shells.delete(id);
  }
}

// Escape sequences out, so the tutor reads the terminal as text.
const plain = (s: string) => s.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[()][A-Z0-9]|\r/g, "");

export async function openShell(
  labId: string,
  size: { cols: number; rows: number },
  onData: (id: string, data: string) => void,
  onExit: (id: string) => void,
): Promise<string> {
  const { l, progress } = await current(labId);
  const id = crypto.randomUUID();
  const entry: Open = { labId, tail: "", shell: null as unknown as docker.Shell };
  entry.shell = await docker.shell(
    progress.containerId!,
    [l.shell, "-l"],
    size,
    (data) => {
      entry.tail = (entry.tail + plain(data)).slice(-TERMINAL_TAIL);
      onData(id, data);
    },
    () => {
      shells.delete(id);
      onExit(id);
    },
    { workdir: l.workdir, env: env(l) },
  );
  shells.set(id, entry);
  return id;
}

export const writeShell = (id: string, data: string) => shells.get(id)?.shell.write(data);
export const resizeShell = (id: string, cols: number, rows: number) => shells.get(id)?.shell.resize(cols, rows);
export const closeShell = (id: string) => {
  shells.get(id)?.shell.close();
  shells.delete(id);
};

// ───────────────────────── Tutor ─────────────────────────

const TUTOR = `You are a patient senior engineer coaching someone through a hands-on lab. They are working in a real terminal inside a container, fixing something that was deliberately broken.

Your job is to nudge, not to solve:
- Never give the fix, the exact command that fixes it, or the corrected file contents.
- Ask one good question or point at one thing to look at next (an error message, a command that would reveal more, a file, a concept).
- Ground what you say in their terminal output and the failed check. If they're close, say so.
- Keep it to 2–4 short sentences. Plain text, with \`inline code\` for commands or paths. No headings or lists.`;

const tutors = new Map<string, AbortController>();

export type TutorEvent = { id: string; type: "text"; text: string } | { id: string; type: "end" } | { id: string; type: "error"; message: string };

export async function askTutor(id: string, labId: string, question: string, lastCheck: string, send: (e: TutorEvent) => void) {
  const controller = new AbortController();
  tutors.set(id, controller);
  try {
    const { l, progress } = await current(labId);
    const step = l.steps[progress.step]!;
    const terminal = [...shells.values()].filter((s) => s.labId === labId).map((s) => s.tail).join("\n").trim();
    const context = [
      `Lab: ${l.title} (step ${progress.step + 1} of ${l.steps.length}: ${step.title})`,
      `Step instructions:\n${step.doc.trim()}`,
      `How the check verifies the fix (do not reveal it):\n${step.check.trim()}`,
      `Their latest check output:\n${lastCheck.trim() || "(they haven't run the check yet)"}`,
      `Their recent terminal:\n${terminal || "(empty)"}`,
      `Failed checks so far on this step: ${progress.attempts}`,
    ].join("\n\n");
    const messages: Message[] = [{ role: "user", content: `${context}\n\nTheir question: ${question.trim() || "I'm stuck. What should I look at?"}` }];
    await stream(TUTOR, messages, (text) => send({ id, type: "text", text }), controller.signal);
    send({ id, type: "end" });
  } catch (error) {
    if (!controller.signal.aborted) send({ id, type: "error", message: error instanceof Error ? error.message : String(error) });
    else send({ id, type: "end" });
  } finally {
    tutors.delete(id);
  }
}

export const cancelTutor = (id: string) => tutors.get(id)?.abort();
