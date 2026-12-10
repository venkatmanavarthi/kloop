import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import type { CheckResult, DockerStatus, FileEntry, LabEntry, LabsCatalog } from "../../preload";
import { inline, markdown } from "./markdown";
import { languageFor, monaco } from "./monaco";

// The Labs page: a catalog of hands-on labs, and the lab screen (steps, instructions and Check on
// the left; Monaco and a terminal into the lab's container on the right). Docker and the lab
// scripts run in the main process (src/core/labs); this page only talks to them through preload.

const api = window.krackloop.labs;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", ...children: (Node | string)[]) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
};
const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

const TRACKS: Record<string, { name: string; blurb: string }> = {
  linux: { name: "Linux", blurb: "The shell, permissions, processes, disks and networks: what everything else runs on." },
  docker: { name: "Docker", blurb: "Images that won't build, containers that won't stay up." },
  kubernetes: { name: "Kubernetes", blurb: "Pods in CrashLoopBackOff, probes, ConfigMaps and Services." },
  python: { name: "Python", blurb: "Virtualenvs, imports, packaging and the things that break them." },
  go: { name: "Go", blurb: "Modules, races, and services that misbehave under load." },
};
const LEVELS = { beginner: "Beginner", intermediate: "Intermediate", advanced: "Advanced" };
const KINDS = { learn: "Learn", fix: "Fix" };
const RANK = { beginner: 0, intermediate: 1, advanced: 2 };

let docker: DockerStatus | null = null;
let entries: LabEntry[] = [];
let lab: LabEntry | null = null;
let lastCheck = "";
let hintsShown = 0;

// ───────────────────────── Busy overlay ─────────────────────────

let busyDepth = 0;
async function busy<T>(text: string, work: () => Promise<T>): Promise<T> {
  busyDepth++;
  $("busy").hidden = false;
  $("busy-text").textContent = text;
  $("busy-bar").style.width = "0";
  $("busy").dataset.indeterminate = "";
  try {
    return await work();
  } finally {
    if (--busyDepth === 0) $("busy").hidden = true;
  }
}

api.onStatus((status) => {
  if (status.labId !== lab?.id && status.labId !== opening) return;
  $("busy-text").textContent = status.text;
  if (status.fraction !== undefined) {
    delete $("busy").dataset.indeterminate;
    $("busy-bar").style.width = `${Math.round(status.fraction * 100)}%`;
  } else $("busy").dataset.indeterminate = "";
});

// ───────────────────────── Docker ─────────────────────────

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(bytes < 10 * 1024 ** 3 ? 1 : 0)} GB`;

async function refreshDocker(): Promise<DockerStatus> {
  $("setup").dataset.state = "checking";
  $("setup-title").textContent = "Checking Docker…";
  docker = await api.docker().catch((error) => ({ state: "stopped" as const, message: message(error) }));
  const pill = $("docker-pill");
  pill.dataset.state = docker.state;
  $("setup").dataset.state = docker.state;
  $("setup-install").hidden = docker.state !== "missing";
  const isMac = navigator.platform.startsWith("Mac");
  if (docker.state === "missing") {
    pill.textContent = "Docker not found";
    $("setup-title").textContent = "Labs need Docker";
    $("setup-text").textContent = `Every lab runs in containers on your own machine, and nothing touches your other containers. Install ${
      isMac ? "Docker Desktop, OrbStack or Colima" : "Docker Desktop or Docker Engine"
    }, start it, then click Check again.`;
  } else if (docker.state === "stopped") {
    pill.textContent = "Docker not running";
    $("setup-title").textContent = "Docker isn't running";
    $("setup-text").textContent = `Docker is installed, but KrackLoop couldn't reach it (${docker.message.replace(/\.$/, "")}). Start ${
      isMac ? "Docker Desktop (or OrbStack or Colima)" : "Docker"
    }, wait until it says it's running, then click Check again.`;
  } else {
    pill.textContent = `Docker ${docker.version}`;
    $("setup-title").textContent = docker.lowMemory ? "Docker is running, but it's short on memory" : "Docker is ready";
    $("setup-text").textContent = docker.lowMemory
      ? `Docker has ${gb(docker.memory)} of memory. Python and Go labs are fine; Kubernetes labs need about 4 GB. Raise it in Docker's settings under Resources.`
      : `Docker ${docker.version} with ${gb(docker.memory)} of memory and ${docker.cpus} CPUs.`;
  }
  renderCatalog();
  return docker;
}

$("setup-retry").addEventListener("click", refreshDocker);
$("setup-install").addEventListener("click", () => api.getDocker());

// ───────────────────────── Catalog ─────────────────────────

/** Steps passed so far. */
const stepsDone = (l: LabEntry) => {
  const p = l.progress;
  return p ? (p.completed ? l.steps.length : p.step + (p.passed ? 1 : 0)) : 0;
};
const percent = (l: LabEntry) => Math.round((stepsDone(l) / l.steps.length) * 100);

const LAST = "krackloop.labs.last";
const TAB = "krackloop.labs.track";

function renderCatalog() {
  const tracks = $("tracks");
  tracks.replaceChildren();
  // Nothing downloaded yet: the message above says why, and empty tracks would only say "Coming soon".
  $("track-tabs").replaceChildren();
  $("continue").hidden = true;
  if (!entries.length) return;
  const ready = docker?.state === "ready";
  // Tracks this build doesn't describe yet still show, after the known ones.
  const unknown = [...new Set(entries.map((l) => l.track))].filter((t) => !TRACKS[t]).sort();
  const known = Object.entries(TRACKS).filter(([t]) => entries.some((l) => l.track === t));
  const all = [...known, ...unknown.map((t) => [t, { name: t[0]!.toUpperCase() + t.slice(1), blurb: "" }] as const)];

  // Pick up where you left off: the lab opened last, unless it's finished.
  const last = entries.find((l) => l.id === localStorage.getItem(LAST));
  if (last?.progress && !last.progress.completed) {
    const b = $("continue") as HTMLButtonElement;
    b.replaceChildren(
      make("span", "lcontinue__label", "Continue"),
      make("span", "lcontinue__title", last.title),
      make("span", "lcontinue__meta", `Step ${last.progress.step + 1} of ${last.steps.length} · ${last.steps[last.progress.step]?.title ?? ""}`),
      make("span", "lcontinue__go", "→"),
    );
    b.disabled = !ready;
    b.onclick = () => openLab(last.id);
    b.hidden = false;
  }

  // One track at a time, or all of them.
  const tab = localStorage.getItem(TAB) ?? "all";
  const shown = tab === "all" || !all.some(([t]) => t === tab) ? "all" : tab;
  for (const [track, name] of [["all", "All"], ...all.map(([t, info]) => [t, info.name])] as [string, string][]) {
    const b = make("button", "lfilter", name) as HTMLButtonElement;
    b.type = "button";
    b.setAttribute("aria-pressed", String(track === shown));
    b.addEventListener("click", () => {
      localStorage.setItem(TAB, track);
      renderCatalog();
    });
    $("track-tabs").append(b);
  }

  for (const [track, info] of all) {
    if (shown !== "all" && track !== shown) continue;
    // Beginner to advanced, then in the order the lab's author set.
    const labs = entries
      .filter((l) => l.track === track)
      .sort((a, b) => RANK[a.level] - RANK[b.level] || a.order - b.order || a.title.localeCompare(b.title));
    const finished = labs.filter((l) => l.progress?.completed).length;
    const section = make(
      "section",
      "ltrack",
      make("div", "ltrack__head", make("h2", "ltrack__name", info.name), make("span", "ltrack__count", `${finished} of ${labs.length} labs completed`)),
      make("p", "ltrack__blurb", info.blurb),
    );
    const list = make("div", "ltrack__labs");
    if (!labs.length) list.append(make("p", "ltrack__soon", "Coming soon."));
    for (const l of labs) {
      const p = l.progress;
      const done = stepsDone(l);
      const pct = percent(l);
      const learn = l.steps.filter((st) => st.kind === "learn").length;
      const level = make("span", "lcard__level", LEVELS[l.level]);
      level.dataset.level = l.level;
      const card = make(
        "button",
        "lcard",
        level,
        make("span", "lcard__title", l.title),
        make("span", "lcard__summary", l.summary),
        make("span", "lcard__meta", `${learn} learn · ${l.steps.length - learn} fix · ~${l.minutes} min`),
        make(
          "span",
          "lcard__progress",
          make("span", "lcard__dots", ...l.steps.map((_, i) => make("i", i < done ? "done" : p && i === p.step && !p.completed ? "now" : ""))),
          make("span", "", p?.completed ? "100% · Completed" : p ? `${pct}% · Step ${p.step + 1} of ${l.steps.length}` : "Not started"),
        ),
      ) as HTMLButtonElement;
      card.type = "button";
      card.disabled = !ready;
      card.title = ready ? "" : "Start Docker to open labs";
      card.addEventListener("click", () => openLab(l.id));
      list.append(card);
    }
    section.append(list);
    tracks.append(section);
  }
}

function showCatalogResult({ labs, errors, source }: LabsCatalog) {
  entries = labs;
  $("catalog-errors").hidden = !errors.length;
  $("catalog-errors").textContent = errors.length ? `Some labs couldn't be loaded: ${errors.join("; ")}` : "";
  // Labs are downloaded, not built in: say when that's happening or why it failed.
  const box = $("catalog-source");
  const [state, text] = source.local
    ? ["info", "Showing labs from your local folder (KRACKLOOP_LABS_DIR)."]
    : source.error && !labs.length
      ? ["error", `Couldn't download labs. Check your internet connection. (${source.error})`]
      : source.error
        ? ["info", "You're offline, so these are the labs downloaded earlier."]
        : source.syncing && !labs.length
          ? ["info", "Downloading labs…"]
          : ["", ""];
  box.hidden = !text;
  box.dataset.state = state!;
  $("catalog-source-text").textContent = text!;
  $("catalog-retry").hidden = !source.error;
  renderCatalog();
}

async function loadCatalog() {
  showCatalogResult(await api.catalog());
}

$("catalog-retry").addEventListener("click", async () => {
  const retry = $<HTMLButtonElement>("catalog-retry");
  retry.disabled = true;
  $("catalog-source-text").textContent = "Downloading labs…";
  try {
    showCatalogResult(await api.refresh());
  } finally {
    retry.disabled = false;
  }
});

// New or updated labs arrived in the background.
api.onCatalogChange(() => {
  if (!$("catalog").hidden) loadCatalog();
});

async function showCatalog() {
  if (lab) {
    await saveAll().catch(() => {});
    leaveLab();
  }
  $("lab").hidden = true;
  $("catalog").hidden = false;
  $("crumb-sep").hidden = true;
  $("crumb-lab").textContent = "";
  location.hash = "";
  loadCatalog();
}

$("to-catalog").addEventListener("click", showCatalog);

// ───────────────────────── Lab screen ─────────────────────────

$("review-back").addEventListener("click", () => review(null));

// Code that isn't shell: YAML, Dockerfiles, Go, Python. Only shell blocks get paste buttons.
const NOT_SHELL = /^\s*([\w.-]+:(\s|$)|[A-Z]{3,}\b|package |func |import |type |def |class |async |await |return |if |for .* in .*:|\}|\{|- |#!)|:=|\{\s*$|:\s*$/;

/** In shell blocks of the instructions, a button per command types it into the terminal (without Enter). */
function addPasteButtons(doc: HTMLElement) {
  for (const code of doc.querySelectorAll("pre > code")) {
    const lines = (code.textContent ?? "").split("\n");
    const commands = lines.filter((l) => l.trim() && !l.trim().startsWith("#"));
    if (!commands.length || commands.some((l) => NOT_SHELL.test(l))) continue;
    code.replaceChildren(
      ...lines.map((line) => {
        const row = make("span", "lcmd", line);
        // A comment after two or more spaces explains the command; it isn't part of it.
        const command = line.replace(/\s{2,}#.*$/, "").trim();
        if (command && !command.startsWith("#")) {
          const b = make("button", "lcmd__paste", "▸") as HTMLButtonElement;
          b.type = "button";
          b.title = `Type into the terminal: ${command}`;
          b.addEventListener("click", () => {
            if (!session) return;
            session.write(command);
            term?.focus();
          });
          row.prepend(b);
        }
        return row;
      }),
    );
    code.parentElement!.classList.add("lshell");
  }
}

let opening: string | null = null;

async function openLab(id: string) {
  if (opening) return; // one lab at a time: a second open would mix their files and terminals
  if (lab) {
    await saveAll().catch(() => {});
    leaveLab();
  }
  opening = id;
  localStorage.setItem(LAST, id);
  try {
    lab = await busy("Starting the lab…", () => api.open(id));
  } catch (error) {
    alert(`The lab couldn't start.\n\n${message(error)}`);
    return;
  } finally {
    opening = null;
  }
  location.hash = id;
  $("catalog").hidden = true;
  $("lab").hidden = false;
  $("crumb-sep").hidden = false;
  $("crumb-lab").textContent = lab.title;
  resetStepUi();
  renderLab();
  layoutEditor();
  await openTerminal();
  await refreshFiles();
  await openStepFiles();
}

function leaveLab() {
  closeTerminal();
  for (const file of open.values()) file.model.dispose();
  open.clear();
  active = null;
  editor.setModel(null);
  renderTabs();
  lab = null;
}

function resetStepUi() {
  viewing = null;
  lastCheck = "";
  hintsShown = 0;
  $("result").hidden = true;
  $("solution").hidden = true;
  $("tutor").hidden = true;
  $("hints").replaceChildren();
}

/** A step the learner passed and reopened to re-read, or null for the current step. */
let viewing: number | null = null;

/** Passed steps (and every step of a finished lab) can be reopened, read-only. */
const canReview = (i: number) => !!lab?.progress && (lab.progress.completed || i < lab.progress.step || (i === lab.progress.step && lab.progress.passed));

function review(i: number | null) {
  if (!lab?.progress) return;
  viewing = i === null || i === lab.progress.step ? null : i;
  renderLab();
  document.querySelector(".lside__scroll")?.scrollTo({ top: 0 });
}

function renderLab() {
  if (!lab?.progress) return;
  const p = lab.progress;
  if (viewing !== null && !canReview(viewing)) viewing = null;
  const shown = viewing ?? p.step;
  const step = lab.steps[shown]!;
  $("lab").toggleAttribute("data-reviewing", viewing !== null);
  $("review-text").textContent = viewing !== null ? `You passed this step. Your lab is on step ${p.step + 1}.` : "";
  $("review-back").textContent = `Back to step ${p.step + 1}`;

  $("steps").replaceChildren(
    ...lab.steps.map((s, i) => {
      const state = i < p.step || (i === p.step && p.passed) ? "passed" : i === p.step ? "current" : "locked";
      const item = make("li", "lstep", make("span", "lstep__mark"), make("span", "lstep__title", s.title), make("span", "lstep__kind", KINDS[s.kind]));
      item.dataset.kind = s.kind;
      item.dataset.state = state;
      item.title = state === "locked" ? "Pass the step before it to unlock" : canReview(i) && i !== p.step ? `Read "${s.title}" again` : s.title;
      if (i === p.step) item.setAttribute("aria-current", "step");
      if (i === shown) item.dataset.shown = "";
      if (canReview(i) || i === p.step) {
        item.tabIndex = 0;
        item.setAttribute("role", "button");
        item.addEventListener("click", () => review(i));
        item.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            review(i);
          }
        });
      }
      return item;
    }),
  );

  const pct = percent(lab);
  $("lab-progress-fill").style.width = `${pct}%`;
  $("lab-progress").setAttribute("aria-valuenow", String(pct));
  $("lab-progress-text").textContent = `${pct}% complete`;

  $("step-kind").textContent = KINDS[step.kind];
  $("step-kind").dataset.kind = step.kind;
  $("step-title").textContent = `${shown + 1}. ${step.title}`;
  $("doc").replaceChildren(markdown(step.doc));
  addPasteButtons($("doc"));

  const last = p.step === lab.steps.length - 1;
  $("next").hidden = !p.passed || last;
  $("check").hidden = p.passed && !last;
  $("check").textContent = p.completed ? "Check again" : "Check";
  const remaining = step.hints.length - hintsShown;
  $("hint").hidden = remaining <= 0 || p.passed;
  $("hint").textContent = hintsShown ? `Another hint (${remaining} left)` : "Hint";
  $("show-solution").hidden = p.passed || p.attempts < 2 || !$("solution").hidden;
  $("ask").hidden = p.passed;
}

$("hint").addEventListener("click", () => {
  if (!lab?.progress) return;
  const hints = lab.steps[lab.progress.step]!.hints;
  if (hintsShown >= hints.length) return;
  $("hints").append(make("li", "lhint", ...inline(hints[hintsShown]!)));
  hintsShown++;
  renderLab();
});

$("show-solution").addEventListener("click", async () => {
  if (!lab) return;
  if (!confirm("Show one way to fix this step? Try a hint or the tutor first if you'd like to work it out.")) return;
  $("solution-code").textContent = await api.solution(lab.id);
  $("solution").hidden = false;
  renderLab();
});

function showResult(result: CheckResult) {
  lastCheck = result.output;
  $("result").hidden = false;
  $("result").dataset.passed = String(result.passed);
  $("result-head").textContent = result.passed
    ? lab && result.progress.completed
      ? "✓ Passed. That's the whole lab."
      : "✓ Passed. The next step is unlocked."
    : "✗ Not yet";
  $("result-out").textContent = result.output || (result.passed ? "" : "The check failed without saying why.");
}

$("check").addEventListener("click", async () => {
  if (!lab) return;
  const button = $<HTMLButtonElement>("check");
  button.disabled = true;
  button.textContent = "Checking…";
  try {
    await saveAll();
    const result = await api.check(lab.id);
    lab.progress = result.progress;
    showResult(result);
    $("result").scrollIntoView({ block: "nearest", behavior: "smooth" });
  } catch (error) {
    showResult({ passed: false, output: message(error), progress: lab.progress! });
  } finally {
    button.disabled = false;
    renderLab();
  }
});

$("next").addEventListener("click", async () => {
  if (!lab) return;
  try {
    const coming = lab.steps[lab.progress!.step + 1];
    lab.progress = await busy(coming?.kind === "learn" ? "Setting up the next step…" : "Breaking something…", () => api.next(lab!.id));
  } catch (error) {
    alert(message(error));
    return;
  }
  resetStepUi();
  renderLab();
  $("lab").querySelector(".lside__scroll")?.scrollTo(0, 0);
  await refreshFiles(true);
  await openStepFiles();
  term?.focus();
});

$("reset").addEventListener("click", async () => {
  if (!lab) return;
  if (!confirm("Put this step back to its broken state? Anything you changed in this step is lost.")) return;
  closeTerminal();
  try {
    lab.progress = await busy("Resetting the step…", () => api.reset(lab!.id));
  } catch (error) {
    alert(message(error));
  }
  resetStepUi();
  renderLab();
  await openTerminal();
  await refreshFiles(true);
  await openStepFiles();
});

$("restart").addEventListener("click", async () => {
  if (!lab) return;
  if (!confirm("Start this lab over from step 1? Your progress and the lab's files are reset.")) return;
  const id = lab.id;
  leaveLab();
  try {
    await busy("Removing the lab…", () => api.restart(id));
  } catch (error) {
    alert(message(error));
  }
  await openLab(id);
});

// ───────────────────────── Tutor ─────────────────────────

let stopTutor: (() => void) | null = null;

$("ask").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!lab) return;
  stopTutor?.();
  const input = $<HTMLInputElement>("ask-input");
  const text = $("tutor-text");
  $("tutor").hidden = false;
  $("tutor").dataset.state = "thinking";
  text.textContent = "";
  let written = "";
  stopTutor = api.tutor(lab.id, input.value, lastCheck, (event) => {
    if (event.type === "text") {
      written += event.text;
      text.replaceChildren(...inline(written));
      $("tutor").dataset.state = "writing";
    } else if (event.type === "error") {
      $("tutor").dataset.state = "error";
      text.textContent = /key|provider|sign in|401|403/i.test(event.message)
        ? `The tutor uses the AI provider set in KrackLoop's Settings. ${event.message}`
        : event.message;
    } else {
      delete $("tutor").dataset.state;
      stopTutor = null;
    }
  });
  input.value = "";
});

// ───────────────────────── Editor ─────────────────────────

// base: the file as it was in the container when last loaded or saved, to notice changes made from
// the terminal before the editor's copy is written over them.
type OpenFile = { path: string; model: monaco.editor.ITextModel; saved: number; base: string; view: monaco.editor.ICodeEditorViewState | null };

const editor = monaco.editor.create($("editor"), {
  theme: "labs",
  model: null,
  fontFamily: '"Ubuntu Mono", "SF Mono", Menlo, Consolas, monospace',
  fontSize: 14,
  lineHeight: 21,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  renderWhitespace: "boundary",
  automaticLayout: true,
  padding: { top: 10 },
  tabSize: 4,
  fixedOverflowWidgets: true,
  // No linting: finding the problem from the error and the terminal is the lesson. (Monaco's
  // language services aren't loaded either, see monaco.ts; this keeps squiggles off regardless.)
  renderValidationDecorations: "off",
});

const open = new Map<string, OpenFile>();
let active: OpenFile | null = null;
let files: FileEntry[] = [];

const dirty = (f: OpenFile) => f.model.getAlternativeVersionId() !== f.saved;

function renderTabs() {
  $("tabs").replaceChildren(
    ...[...open.values()].map((f) => {
      const tab = make("button", "ltab", make("span", "", f.path.split("/").pop()!)) as HTMLButtonElement;
      tab.type = "button";
      tab.title = f.path;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(f === active));
      if (dirty(f)) tab.dataset.dirty = "";
      const close = make("span", "ltab__close", "×");
      close.title = "Close";
      close.addEventListener("click", (event) => {
        event.stopPropagation();
        closeFile(f);
      });
      tab.append(close);
      tab.addEventListener("click", () => show(f));
      return tab;
    }),
  );
  const status = $("file-status");
  status.textContent = active ? `${active.path}${dirty(active) ? " · unsaved (⌘S)" : ""}` : "Open a file from the list";
  $("eol").hidden = !active;
  if (active) $("eol").textContent = active.model.getEOL() === "\r\n" ? "CRLF" : "LF";
  $("lang").textContent = active ? active.model.getLanguageId() : "";
}

function show(f: OpenFile) {
  if (active) active.view = editor.saveViewState();
  active = f;
  editor.setModel(f.model);
  if (f.view) editor.restoreViewState(f.view);
  editor.focus();
  renderTabs();
  syncPicker();
}

function closeFile(f: OpenFile) {
  if (dirty(f) && !confirm(`${f.path} has unsaved changes. Close it anyway?`)) return;
  open.delete(f.path);
  f.model.dispose();
  if (active === f) {
    active = null;
    const next = [...open.values()].pop();
    if (next) show(next);
    else editor.setModel(null);
  }
  renderTabs();
  syncPicker();
}

async function openFile(path: string, focus = true) {
  if (!lab) return;
  const existing = open.get(path);
  if (existing) return focus ? show(existing) : undefined;
  const labId = lab.id;
  try {
    const { text, binary } = await api.read(labId, path);
    // The learner may have left, or switched labs, while the file was read.
    if (lab?.id !== labId || open.has(path)) return;
    if (binary) return alert(`${path} isn't a text file.`);
    const model = monaco.editor.createModel(text, languageFor(path), monaco.Uri.from({ scheme: "lab", path: `/${path}` }));
    const f: OpenFile = { path, model, saved: model.getAlternativeVersionId(), base: text, view: null };
    model.onDidChangeContent(() => renderTabs());
    open.set(path, f);
    if (focus || !active) show(f);
    else renderTabs();
  } catch (error) {
    alert(message(error));
  }
}

async function save(f: OpenFile) {
  if (!lab || !dirty(f)) return;
  const version = f.model.getAlternativeVersionId();
  const text = f.model.getValue();
  const now = await api.read(lab.id, f.path).catch(() => null);
  if (now && !now.binary && now.text !== f.base && now.text !== text) {
    const overwrite = confirm(
      `${f.path} was changed outside the editor (in the terminal?) since you opened it.\n\nOK saves the editor's version over it. Cancel keeps the file as it is, and you can close the tab to reload it.`,
    );
    if (!overwrite) return;
  }
  await api.write(lab.id, f.path, text);
  f.saved = version;
  f.base = text;
  renderTabs();
}

async function saveAll() {
  for (const f of open.values()) await save(f);
}

editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
  if (active) save(active).catch((error) => alert(message(error)));
});

$("eol").addEventListener("click", () => {
  if (!active) return;
  const crlf = active.model.getEOL() === "\r\n";
  active.model.pushEOL(crlf ? monaco.editor.EndOfLineSequence.LF : monaco.editor.EndOfLineSequence.CRLF);
  renderTabs();
});

/** The container is the source of truth: files changed from the terminal are re-read, unless the
 * editor holds unsaved changes to them. */
async function reloadClean() {
  if (!lab) return;
  for (const f of open.values()) {
    if (dirty(f)) continue;
    const { text, binary } = await api.read(lab.id, f.path).catch(() => ({ text: null, binary: false }));
    if (text === null || binary) continue;
    if (text === f.model.getValue()) continue;
    // An edit, not setValue, so undo still works and the cursor stays put.
    f.model.pushEditOperations([], [{ range: f.model.getFullModelRange(), text }], () => null);
    // CRLF can't be represented by an edit; match the file's line endings too.
    f.model.pushEOL(text.includes("\r\n") ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
    f.saved = f.model.getAlternativeVersionId();
    f.base = text;
  }
  renderTabs();
}
editor.onDidFocusEditorText(() => reloadClean());
addEventListener("focus", () => reloadClean());

async function refreshFiles(reload = false) {
  if (!lab) return;
  files = await api.files(lab.id).catch(() => []);
  if (reload) await reloadClean();
  syncPicker();
}

function syncPicker() {
  const picker = $<HTMLSelectElement>("files");
  const placeholder = make("option", "", files.length ? `Files (${files.length})` : "No files") as HTMLOptionElement;
  placeholder.value = "";
  picker.replaceChildren(
    placeholder,
    ...files.map((f) => {
      const option = make("option", "", f.path + (open.has(f.path) ? "  •" : "")) as HTMLOptionElement;
      option.value = f.path;
      return option;
    }),
  );
  picker.value = "";
}

$<HTMLSelectElement>("files").addEventListener("focus", () => refreshFiles());
$<HTMLSelectElement>("files").addEventListener("change", (event) => {
  const path = (event.target as HTMLSelectElement).value;
  if (path) openFile(path);
});

async function openStepFiles() {
  if (!lab?.progress) return;
  const wanted = lab.steps[lab.progress.step]!.open ?? lab.open;
  const present = new Set(files.map((f) => f.path));
  const paths = wanted.filter((p) => present.has(p));
  for (const [i, path] of paths.entries()) await openFile(path, i === 0);
  if (!paths.length && files[0] && !active) await openFile(files[0].path);
}

// ───────────────────────── Terminal ─────────────────────────

// The page's neutral dark background, with Ubuntu's terminal palette for ANSI colors.
const TERM_THEME = {
  background: "#1e1e1e",
  foreground: "#eeeeec",
  cursor: "#eeeeec",
  cursorAccent: "#1e1e1e",
  selectionBackground: "#264f78",
  black: "#2e3436", red: "#cc0000", green: "#4e9a06", yellow: "#c4a000",
  blue: "#3465a4", magenta: "#75507b", cyan: "#06989a", white: "#d3d7cf",
  brightBlack: "#555753", brightRed: "#ef2929", brightGreen: "#8ae234", brightYellow: "#fce94f",
  brightBlue: "#729fcf", brightMagenta: "#ad7fa8", brightCyan: "#34e2e2", brightWhite: "#eeeeec",
};

let term: Terminal | null = null;
let fit: FitAddon | null = null;
let session: { write(text: string): void; resize(c: number, r: number): void; close(): Promise<void> } | null = null;
let resizeObserver: ResizeObserver | null = null;
let wantShell = false;

function ensureTerm() {
  if (term) return term;
  term = new Terminal({
    theme: TERM_THEME,
    fontFamily: '"Ubuntu Mono", "SF Mono", Menlo, Consolas, monospace',
    fontSize: 14,
    cursorBlink: true,
    scrollback: 5000,
    allowProposedApi: false,
  });
  fit = new FitAddon();
  term.loadAddon(fit);
  term.open($("terminal"));
  term.onData((data) => {
    if (session) session.write(data);
    else if (wantShell && lab) openTerminal();
  });
  term.onResize(({ cols, rows }) => session?.resize(cols, rows));
  resizeObserver = new ResizeObserver(() => {
    try {
      fit?.fit();
    } catch {}
  });
  resizeObserver.observe($("terminal"));
  return term;
}

async function openTerminal() {
  if (!lab) return;
  const t = ensureTerm();
  wantShell = false;
  fit?.fit();
  $("term-where").textContent = `${lab.id} · ${lab.workdir}`;
  try {
    session = await api.shell(
      lab.id,
      t.cols,
      t.rows,
      (data) => t.write(data),
      () => {
        session = null;
        wantShell = true;
        t.write("\r\n\x1b[2m[The shell ended. Press any key to start a new one.]\x1b[0m\r\n");
        refreshFiles(true);
      },
    );
    t.focus();
  } catch (error) {
    wantShell = true;
    t.write(`\r\n\x1b[31m${message(error)}\x1b[0m\r\n\x1b[2m[Press any key to try again.]\x1b[0m\r\n`);
  }
}

function closeTerminal() {
  wantShell = false;
  session?.close();
  session = null;
  term?.reset();
}

// When the learner presses Enter in the terminal, files may have changed: keep the editor honest.
let reloadTimer: ReturnType<typeof setTimeout> | null = null;
$("terminal").addEventListener("keyup", (event) => {
  if (event.key !== "Enter") return;
  if (reloadTimer) clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => refreshFiles(true), 800);
});

// ───────────────────────── Layout ─────────────────────────

const SPLIT_KEY = "labs.split";

function layoutEditor() {
  const saved = Number(localStorage.getItem(SPLIT_KEY));
  if (saved > 0.15 && saved < 0.85) $("lab").style.setProperty("--split", String(saved));
}

$("split").addEventListener("pointerdown", (event) => {
  const work = $("lab").querySelector<HTMLElement>(".lwork")!;
  const box = work.getBoundingClientRect();
  const handle = event.currentTarget as HTMLElement;
  handle.setPointerCapture(event.pointerId);
  const move = (e: PointerEvent) => {
    const fraction = Math.min(0.85, Math.max(0.15, (e.clientY - box.top) / box.height));
    $("lab").style.setProperty("--split", String(fraction));
  };
  const up = () => {
    handle.removeEventListener("pointermove", move);
    localStorage.setItem(SPLIT_KEY, $("lab").style.getPropertyValue("--split"));
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", up, { once: true });
});

addEventListener("beforeunload", () => {
  session?.close();
});

// ───────────────────────── Start ─────────────────────────

const [, status] = await Promise.all([loadCatalog(), refreshDocker()]);
// Reloading the page (or coming back to it) reopens the lab that was open.
const wanted = decodeURIComponent(location.hash.slice(1));
if (wanted && status.state === "ready" && entries.some((l) => l.id === wanted)) openLab(wanted);
