import { describeBoard } from "../core/board";
import { describeCode, emptyCode, type CodeOps } from "../core/code";
import { DEFAULT_VOICES, KEY_NAMES, MODEL_PRESETS } from "../core/providers";
import { createBoard } from "./board";
import { createCodePad, LANGUAGES } from "./code";
import type { BoardOps, Feedback, Kind, UpdateState, KeyName, LlmProvider, Plan, Session, SettingsView, Setup, TtsProvider, Turn } from "../preload";

// The practice app: home → setup → a spoken interview with Claude → feedback. Settings holds the keys.

const api = window.krackloop;
const app = document.getElementById("app")!;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const action = (name: string) => app.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!;

type Screen = "home" | "setup" | "interview" | "feedback" | "settings";

function show(screen: Screen) {
  app.dataset.screen = screen;
  for (const el of app.querySelectorAll<HTMLElement>("[data-hide-on]"))
    el.hidden = el.dataset.hideOn!.split(" ").includes(screen);
  app.querySelector<HTMLElement>(`.screen[data-screen="${screen}"]`)?.scrollTo(0, 0);
}

function setError(el: HTMLElement, error: unknown) {
  el.hidden = !error;
  el.textContent = error ? (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "";
}

const fill = (list: HTMLElement, items: string[], tag = "li") =>
  list.replaceChildren(...items.map((text) => Object.assign(document.createElement(tag), { textContent: text })));

const VERDICT: Record<Feedback["verdict"], string> = {
  "needs work": "Needs more practice",
  "getting there": "Getting there",
  ready: "Ready for the real thing",
  strong: "Strong interview",
};
// Position on the readiness meter, 1 to 4.
const VERDICT_LEVEL: Record<Feedback["verdict"], number> = { "needs work": 1, "getting there": 2, ready: 3, strong: 4 };

const KIND_NAME: Record<Kind, string> = { jd: "Job", tech: "Technical", system: "System design", coding: "Coding" };

const when = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function title(setup: Setup, plan?: Plan | null) {
  if (setup.kind === "tech") return `${setup.topic} interview`;
  if (setup.kind === "coding") return `${setup.language ?? "Coding"} coding interview`;
  if (setup.kind === "system") {
    const problem = plan?.problem || setup.problem;
    return problem ? `System design · ${problem.replace(/^design (an? )?/i, "").replace(/\.$/, "")}` : "System design interview";
  }
  const role = setup.role || "Job description interview";
  return setup.company ? `${role} at ${setup.company}` : role;
}

// Sessions saved before interview kinds existed were all job interviews.
const normalize = (s: Session): Session => ({ ...s, setup: { ...s.setup, kind: s.setup.kind ?? "jd" } });

// ───────────────────────── Home ─────────────────────────

// Closed mid-interview (or the app quit): it can pick up where it stopped.
const isUnfinished = (s: Session) => !s.endedAt && !s.feedback && s.turns.length > 0;

const RECENT = 6;
let showAllRecent = false;
let recent: Session[] = [];

async function home() {
  show("home");
  const sessions = (await api.sessions.list().catch(() => [] as Session[])).map(normalize);
  if (app.dataset.screen !== "home") return; // Left home while the list loaded.
  recent = sessions;
  renderRecent();
}

function renderRecent() {
  const sessions = recent;
  $("recent").hidden = sessions.length === 0;
  const more = $("recent-more");
  more.hidden = sessions.length <= RECENT;
  more.textContent = showAllRecent ? "Show fewer" : `Show all ${sessions.length}`;
  $("recent-list").replaceChildren(...(showAllRecent ? sessions : sessions.slice(0, RECENT)).map(recentRow));
}

function recentRow(session: Session) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.className = "row";
  const unfinished = isUnfinished(session);
  const text = document.createElement("span");
  text.className = "row__text";
  text.append(
    Object.assign(document.createElement("span"), { className: "row__title", textContent: title(session.setup, session.plan) }),
    Object.assign(document.createElement("span"), {
      className: "row__meta",
      textContent: `${KIND_NAME[session.setup.kind ?? "jd"]} · ${session.setup.minutes} min · ${when(session.startedAt)}`,
    }),
  );
  // The pill's tone follows the verdict; an unfinished interview gets a call to action instead.
  const pill = Object.assign(document.createElement("span"), {
    className: "pill",
    textContent: session.feedback ? VERDICT[session.feedback.verdict] : unfinished ? "Resume" : "No feedback yet",
  });
  pill.dataset.tone = session.feedback ? session.feedback.verdict : unfinished ? "resume" : "none";
  button.append(text, pill);
  button.addEventListener("click", () => (unfinished ? resumeInterview(session) : showFeedback(session)));
  item.append(button);
  return item;
}

$("recent-more").addEventListener("click", () => {
  showAllRecent = !showAllRecent;
  renderRecent();
});

// ───────────────────────── Setup ─────────────────────────

const setupForm = $<HTMLFormElement>("setup");
const field = (name: string) => setupForm.elements.namedItem(name) as HTMLInputElement & RadioNodeList;
const lastSetup: Partial<Record<Kind, Setup>> = {};

const SETUP_TITLE: Record<Kind, string> = {
  jd: "Interview for a job",
  tech: "Technical interview",
  system: "System design interview",
  coding: "Coding interview",
};

const PROBLEM_PLACEHOLDER: Partial<Record<Kind, string>> = {
  system: "e.g. Design a URL shortener. Leave blank and the interviewer picks one",
  coding: "e.g. Merge overlapping intervals. Leave blank and the interviewer picks one",
};

field("language").replaceChildren(...LANGUAGES.map((name) => new Option(name, name)));

function newInterview(kind: Kind, prefill: Setup | null = lastSetup[kind] ?? null) {
  setError($("setup-error"), null);
  setupForm.dataset.kind = kind;
  $("setup-title").textContent = SETUP_TITLE[kind];
  for (const el of setupForm.querySelectorAll<HTMLElement>("[data-for]")) el.hidden = !el.dataset.for!.split(" ").includes(kind);
  // The job description leads a job interview; elsewhere it's optional context after the main field.
  const jdField = $("jd-field");
  const jd = field("jobDescription") as unknown as HTMLTextAreaElement;
  if (kind === "jd") setupForm.querySelector(".heading")!.after(jdField);
  else (kind === "tech" ? field("topic") : field("problem")).closest("label")!.after(jdField);
  $("jd-optional").hidden = kind === "jd";
  jd.rows = kind === "jd" ? 7 : 4;
  jd.placeholder = kind === "jd" ? "Paste the posting here" : "Paste a posting to tailor the questions to that role";
  field("problem").placeholder = PROBLEM_PLACEHOLDER[kind] ?? "";
  if (prefill) {
    field("role").value = prefill.role;
    field("company").value = prefill.company;
    field("jobDescription").value = prefill.jobDescription;
    field("topic").value = prefill.topic ?? "";
    field("problem").value = prefill.problem ?? "";
    field("focus").value = prefill.focus ?? "mixed";
    field("level").value = prefill.level ?? "mid";
    if (prefill.language) field("language").value = prefill.language;
    field("minutes").value = String(prefill.minutes);
  }
  show("setup");
  const first = { jd: "jobDescription", tech: "topic", system: "problem", coding: "problem" }[kind];
  field(first).focus();
}

setupForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const kind = setupForm.dataset.kind as Kind;
  const value = (name: string) => field(name).value.trim();
  const setup: Setup = {
    kind,
    role: kind === "jd" ? value("role") : "",
    company: kind === "jd" ? value("company") : "",
    jobDescription: value("jobDescription"),
    focus: (value("focus") || "mixed") as Setup["focus"],
    topic: kind === "tech" ? value("topic") : undefined,
    problem: kind === "system" || kind === "coding" ? value("problem") || undefined : undefined,
    language: kind === "coding" ? value("language") || "Python" : undefined,
    level: kind === "jd" ? undefined : ((value("level") || "mid") as Setup["level"]),
    minutes: Number(value("minutes") || 45),
  };
  if (kind === "jd" && !setup.role && !setup.jobDescription)
    return setError($("setup-error"), "Paste the job description, or at least name the role.");
  if (kind === "tech" && !setup.topic) return setError($("setup-error"), "Name the technology you want to be interviewed on.");
  let settings: SettingsView;
  try {
    settings = await api.settings.get();
  } catch (error) {
    return setError($("setup-error"), error);
  }
  const missing = missingSetup(settings);
  if (missing) return setError($("setup-error"), `${missing} in Settings before you start.`);
  lastSetup[kind] = setup;
  startInterview(setup, settings);
});

// The keys the chosen providers need (Ollama runs locally and needs none).
function neededKeys(llm: LlmProvider, tts: string, stt: string): Set<KeyName> {
  const needed = new Set<KeyName>();
  const modelKey = MODEL_PRESETS[llm]?.key;
  if (modelKey) needed.add(modelKey);
  if (tts !== "system") needed.add(tts as KeyName);
  if (stt !== "typing") needed.add(stt as KeyName);
  return needed;
}

// What's still needed before an interview can run, as the start of a sentence; null when nothing.
function missingSetup(settings: SettingsView): string | null {
  if (settings.llm === "chatgpt" && !settings.chatgpt?.signedIn) return "Sign in with ChatGPT";
  for (const name of neededKeys(settings.llm, settings.tts, settings.stt))
    if (settings.keys[name] === "missing") return `Add your ${KEY_NAMES[name]} API key`;
  return null;
}

// ───────────────────────── Interview ─────────────────────────

type Phase = "preparing" | "thinking" | "speaking" | "listening" | "transcribing" | "reviewing" | "error";

const orb = $("orb");
const stateText = $("state");
const lineText = $("line");
const typedForm = $<HTMLFormElement>("typed");
const typedInput = typedForm.querySelector("textarea")!;
const retry = action("retry");
const clock = $("clock");

const PHASE_TEXT: Record<Phase, string> = {
  preparing: "Your interviewer is joining…",
  thinking: "",
  speaking: "",
  listening: "Listening",
  transcribing: "",
  reviewing: "Reviewing your interview…",
  error: "Something went wrong",
};

let session: Session | null = null;
let typing = false;
let phase: Phase = "thinking";
let retryStep: (() => void) | null = null;
// Bumped whenever the interview ends, so late async results from an old run are ignored.
let run = 0;

let cancelLine: (() => void) | null = null;

function setPhase(next: Phase) {
  phase = next;
  orb.dataset.state = next;
  const who = session?.plan ? `${session.plan.interviewer_name} · ${session.plan.interviewer_title}` : "";
  stateText.textContent =
    next === "listening" && typing ? "Your turn" : ["speaking", "thinking", "transcribing"].includes(next) ? who : PHASE_TEXT[next];
  retry.hidden = next !== "error";
  clock.hidden = next === "reviewing" || next === "preparing";
  typedForm.hidden = !(next === "listening" && typing);
  if (next !== "listening") orb.style.setProperty("--level", "0");
  if (next !== "error") setError($("interview-error"), null);
}

function fail(error: unknown, step: () => void) {
  // Drop whatever was still queued to be said or handled for the step that failed.
  run++;
  voiceQueue = Promise.resolve();
  stopAudio();
  stopMeter();
  retryStep = step;
  setPhase("error");
  setError($("interview-error"), error);
}

// ── The clock ──
// Real time from the first question. Claude sees it after every answer and paces the plan by it.

let clockBase = 0;
let clockSince: number | null = null;
let clockTimer = 0;

const elapsed = () => clockBase + (clockSince === null ? 0 : performance.now() - clockSince);
const mmss = (ms: number) => {
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

function runClock(on: boolean) {
  if (on && clockSince === null) clockSince = performance.now();
  if (!on && clockSince !== null) {
    clockBase = elapsed();
    clockSince = null;
  }
}

function renderClock() {
  if (!session) return;
  const ms = elapsed();
  session.elapsedMs = ms;
  clock.textContent = `${mmss(ms)} / ${session.setup.minutes}:00`;
  clock.toggleAttribute("data-late", ms > session.setup.minutes * 60000);
}

// ── The whiteboard (system design only) ──
// The candidate draws while they talk. Drawing counts as still answering: it holds off the silence that
// ends an answer, and drawing after the answer was handed over takes it back, like speaking would.

const interviewScreen = app.querySelector<HTMLElement>('.screen[data-screen="interview"]')!;
let boardSave = 0;
const board = createBoard($("board"), {
  onChange(next) {
    if (!session || session.setup.kind !== "system") return;
    session.board = next;
    clearTimeout(boardSave);
    const s = session;
    boardSave = window.setTimeout(() => api.sessions.save(s), 800);
  },
  onActivity() {
    if (phase === "listening") lastVoice = performance.now();
    // Only take an answer back when there is one: not during the opening line or after a resume.
    else if (!typing && stream && (phase === "transcribing" || (phase === "thinking" && session?.turns.at(-1)?.speaker === "candidate")))
      keepAnswering(run);
  },
});

// ── The editor (coding only) ──
// Like the whiteboard: typing counts as still answering, and the interviewer reads the code with each answer.
const codePad = createCodePad($("code"), {
  onChange(next) {
    if (!session || session.setup.kind !== "coding") return;
    session.code = next;
    clearTimeout(boardSave);
    const s = session;
    boardSave = window.setTimeout(() => api.sessions.save(s), 800);
  },
  onActivity() {
    if (phase === "listening") lastVoice = performance.now();
  },
});

function enterInterview(s: Session, settings: SettingsView) {
  run++;
  session = s;
  const drawing = s.setup.kind === "system";
  const coding = s.setup.kind === "coding";
  // The whiteboard and the editor share a layout: the workspace on the left, the interviewer on the right.
  interviewScreen.toggleAttribute("data-board", drawing || coding);
  $("board").hidden = !drawing;
  $("code").hidden = !coding;
  if (drawing) board.load(s.board);
  if (coding) codePad.load((s.code ??= emptyCode(s.setup.language)));
  typing = settings.stt === "typing";
  clockBase = s.elapsedMs;
  clockSince = null;
  carried = "";
  clearInterval(clockTimer);
  clockTimer = window.setInterval(renderClock, 250);
  renderClock();
  lineText.textContent = "";
  api.keepAwake(true);
  show("interview");
  if (drawing) board.fit();
}

function startInterview(setup: Setup, settings: SettingsView) {
  enterInterview(
    { id: crypto.randomUUID(), startedAt: Date.now(), setup, plan: null, turns: [], elapsedMs: 0, endedAt: null, feedback: null },
    settings,
  );
  prepare();
}

// Claude drafts the interview's structure and timing once; the clock starts when it's ready.
async function prepare() {
  const current = run;
  const s = session!;
  setPhase("preparing");
  try {
    s.plan = await api.interview.plan(s.setup);
    if (current !== run) return;
    // A coding problem goes up beside the editor before the interviewer says a word.
    if (s.setup.kind === "coding" && s.plan.problem && !s.code?.notes.length)
      codePad.load((s.code = { ...(s.code ?? emptyCode(s.setup.language)), notes: [s.plan.problem] }));
    await api.sessions.save(s);
    runClock(true);
    interviewerTurn();
  } catch (error) {
    if (current === run) fail(error, prepare);
  }
}

async function resumeInterview(s: Session) {
  const settings = await api.settings.get();
  const missing = missingSetup(settings);
  if (missing) return openSettings(`${missing} to resume this interview.`);
  enterInterview(s, settings);
  if (!s.plan) return prepare();
  runClock(true);
  const last = s.turns.at(-1);
  if (!last || last.speaker === "candidate") return interviewerTurn();
  // The interviewer was waiting for an answer: ask the question again, then listen.
  const current = run;
  setPhase("speaking");
  lineText.textContent = last.text;
  voiceQueue = Promise.resolve();
  enqueueSentence(last.text, current);
  voiceQueue.then(() => {
    if (current === run) listen();
  });
}

// ── The interviewer speaks ──
// Claude's reply streams in sentence by sentence. Each sentence's audio is requested the moment it
// arrives, so the first one plays while the rest are still being written and voiced.

let voiceQueue: Promise<void> = Promise.resolve();
let playing: HTMLAudioElement | null = null;

function interviewerTurn() {
  const current = run;
  const s = session!;
  setPhase("thinking");
  voiceQueue = Promise.resolve();
  let first = true;
  cancelLine = api.interview.next(s.setup, s.plan!, s.turns, (event) => {
    if (current !== run) return;
    // The candidate's answer stays on screen until the interviewer actually starts replying.
    const started = () => {
      if (!first) return;
      first = false;
      lineText.textContent = "";
      stopMeter();
      setPhase("speaking");
    };
    if (event.type === "board") {
      started();
      if (s.setup.kind === "coding") codePad.apply(event.ops as CodeOps);
      else board.apply(event.ops as BoardOps);
      return;
    }
    if (event.type === "sentence") {
      started();
      lineText.textContent = `${lineText.textContent} ${event.text}`.trim();
      enqueueSentence(event.text, current);
      return;
    }
    cancelLine = null;
    if (event.type === "error") return fail(new Error(event.message), interviewerTurn);
    s.turns.push({ speaker: "interviewer", text: event.text, ...(event.drawn.length ? { drawn: event.drawn } : {}) });
    api.sessions.save(s);
    voiceQueue.then(() => {
      if (current !== run) return;
      if (event.done) finish();
      else listen();
    });
  });
}

function enqueueSentence(text: string, current: number) {
  // A voice failure shouldn't stop the interview: the words are on screen.
  const voice = api.speech.speak(text).catch(() => "failed" as const);
  voiceQueue = voiceQueue.then(async () => {
    const clip = await voice;
    if (current !== run || clip === "failed") return;
    if (clip) await play(clip);
    else await speakWithSystemVoice(text);
  });
}

async function play(clip: { data: Uint8Array<ArrayBuffer>; mime: string }) {
  const url = URL.createObjectURL(new Blob([clip.data], { type: clip.mime }));
  try {
    playing = new Audio(url);
    await new Promise<void>((resolve) => {
      playing!.onended = playing!.onpause = playing!.onerror = () => resolve();
      playing!.play().catch(() => resolve());
    });
  } finally {
    playing = null;
    URL.revokeObjectURL(url);
  }
}

function speakWithSystemVoice(text: string) {
  return new Promise<void>((resolve) => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.onend = utterance.onerror = () => resolve();
    speechSynthesis.speak(utterance);
  });
}

function stopAudio() {
  cancelLine?.();
  cancelLine = null;
  playing?.pause();
  speechSynthesis.cancel();
}

// ── The candidate answers ──
// Hands-free, like a real call: the answer ends when the candidate goes quiet. Speech is cut into
// chunks at natural pauses and each chunk is transcribed while they keep talking, so when they finish
// only the last few seconds still need transcribing.
//
// Going quiet to think shouldn't hand the turn over for good: until the interviewer's first sentence
// arrives the mic stays open, and if the candidate starts talking again the reply is canceled and the
// new speech is added to the same answer. Never while the interviewer speaks, so its voice can't
// interrupt itself.

const VOICE_LEVEL = 0.06; // Peak level that counts as speech.
const PAUSE_MS = 600; // A pause this long closes a chunk…
const MIN_CHUNK_MS = 2000; // …once the chunk is at least this long.
const RESUME_MS = 250; // Speech this long after the answer ended means the candidate is still going.
// This much silence after speaking ends the answer. System design answers have longer thinking pauses.
// Coding answers have the longest: the candidate is often typing and thinking at once.
const endMs = () => (session?.setup.kind === "coding" ? 4500 : session?.setup.kind === "system" ? 3500 : 2600);

type Chunk = { blob: Blob; text: Promise<string> };
type Take = { stop(keep: boolean): Promise<void> };

let stream: MediaStream | null = null;
let source: MediaStreamAudioSourceNode | null = null;
let analyser: AnalyserNode | null = null;
let audioContext: AudioContext | null = null;
let take: Take | null = null;
let chunks: Chunk[] = [];
let chunkStart = 0;
let heardInChunk = false;
let heardAny = false;
let lastVoice = 0;
let voiceSince = 0;
let meter = 0;
// Text of an answer the candidate carried on with after the interviewer had started to reply.
let carried = "";
// Bumped each time an answer is handed over or taken back, so a stale transcription is dropped.
let answerId = 0;

const transcribeBlob = async (blob: Blob) =>
  api.speech.transcribe(new Uint8Array(await blob.arrayBuffer()), blob.type);

function addChunk(blob: Blob) {
  const text = transcribeBlob(blob);
  text.catch(() => {}); // Awaited later in collect(); this only silences the unhandled warning.
  chunks.push({ blob, text });
}

// Chromium (the desktop app) records WebM/Opus; Safari's web view on iPhone and iPad records MP4/AAC.
const RECORDING = ["audio/webm;codecs=opus", "audio/mp4"].find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
const recordingType = () => RECORDING.split(";")[0] || "audio/mp4";

// One MediaRecorder per chunk, so each chunk is a complete file the provider can decode.
function record(current: number): Take {
  const recorder = new MediaRecorder(stream!, RECORDING ? { mimeType: RECORDING } : undefined);
  const parts: Blob[] = [];
  let keep = false;
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => {
      if (keep && current === run) addChunk(new Blob(parts, { type: recorder.mimeType.split(";")[0] || recordingType() }));
      resolve();
    };
  });
  recorder.ondataavailable = (e) => e.data.size && parts.push(e.data);
  recorder.start();
  chunkStart = performance.now();
  heardInChunk = false;
  return {
    stop(keepIt) {
      keep = keepIt;
      if (recorder.state !== "inactive") recorder.stop();
      return stopped;
    },
  };
}

async function listen(note?: string) {
  const current = run;
  setPhase("listening");
  if (note) stateText.textContent = note;
  if (typing) {
    typedInput.value = "";
    // Don't pull the candidate out of the editor mid-line.
    if (!codePad.focused()) typedInput.focus();
    return;
  }
  try {
    if (!(await api.speech.requestMic()))
      throw new Error("KrackLoop needs microphone access. Allow it in your device's Settings, or choose typing in Settings.");
    stream ??= await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    if (current !== run || phase !== "listening") return;
    chunks = [];
    carried = "";
    startTake(current);
  } catch (error) {
    if (current === run) fail(error, listen);
  }
}

function startTake(current: number) {
  heardAny = false;
  lastVoice = performance.now();
  voiceSince = 0;
  take = record(current);
  startMeter(current);
}

// Drives the orb, detects pauses (to cut chunks) and the end of the answer, and notices the
// candidate carrying on after the answer was handed over.
function startMeter(current: number) {
  audioContext ??= new AudioContext();
  if (!analyser) {
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 512;
    source = audioContext.createMediaStreamSource(stream!);
    source.connect(analyser);
  }
  const samples = new Uint8Array(analyser.fftSize);
  const tick = () => {
    if (current !== run || !analyser) return;
    if (phase !== "listening" && phase !== "transcribing" && phase !== "thinking") return;
    analyser.getByteTimeDomainData(samples);
    let peak = 0;
    for (const v of samples) peak = Math.max(peak, Math.abs(v - 128));
    const level = peak / 128;
    const now = performance.now();
    const speaking = level > VOICE_LEVEL;
    if (phase !== "listening") {
      voiceSince = speaking ? voiceSince || now : 0;
      if (voiceSince && now - voiceSince > RESUME_MS) return void keepAnswering(current);
    } else {
      orb.style.setProperty("--level", level.toFixed(3));
      if (speaking) {
        lastVoice = now;
        heardInChunk = heardAny = true;
      }
      const silence = now - lastVoice;
      // Keep ticking after the hand-over, to notice the candidate carrying on.
      if (heardAny && silence > endMs()) doneAnswering();
      else if (heardInChunk && silence > PAUSE_MS && now - chunkStart > MIN_CHUNK_MS) {
        const finished = take!;
        take = record(current);
        finished.stop(true);
      }
    }
    meter = requestAnimationFrame(tick);
  };
  cancelAnimationFrame(meter);
  tick();
}

function stopMeter() {
  cancelAnimationFrame(meter);
  orb.style.setProperty("--level", "0");
}

// The candidate went quiet: hand the answer over, but keep the meter running in case they go on.
async function doneAnswering() {
  if (phase !== "listening") return;
  if (typing) {
    const text = typedInput.value.trim();
    if (text) answer(text);
    return;
  }
  setPhase("transcribing");
  const last = take;
  take = null;
  await last?.stop(heardInChunk);
  collect();
}

// The candidate started talking again before the interviewer replied: take the answer back.
function keepAnswering(current: number) {
  if (current !== run || (phase !== "transcribing" && phase !== "thinking")) return;
  answerId++;
  if (phase === "thinking") {
    cancelLine?.();
    cancelLine = null;
    const last = session!.turns.at(-1);
    if (last?.speaker === "candidate") {
      session!.turns.pop();
      carried = last.text;
    }
    chunks = [];
  }
  // While transcribing, the chunks so far stay and the new speech joins them.
  setPhase("listening");
  startTake(current);
  heardAny = true;
}

async function collect() {
  const current = run;
  const id = ++answerId;
  setPhase("transcribing");
  try {
    const said = (await Promise.all(chunks.map((c) => c.text))).filter(Boolean).join(" ");
    if (current !== run || id !== answerId) return;
    const text = `${carried} ${said}`.trim();
    chunks = [];
    carried = "";
    if (!text) {
      stopMeter();
      // While coding, a "pause" is often just keyboard noise: keep listening without a fuss.
      return listen(session?.setup.kind === "coding" ? undefined : "Sorry, I didn't catch that");
    }
    answer(text);
  } catch (error) {
    if (current !== run || id !== answerId) return;
    fail(error, () => {
      for (const chunk of chunks) chunk.text = transcribeBlob(chunk.blob);
      collect();
    });
  }
}

function answer(text: string) {
  const s = session!;
  // A snapshot of the whiteboard goes with each answer, so the interviewer sees what was drawn by then.
  const drawing = s.setup.kind === "system" ? { board: describeBoard(s.board) } : s.setup.kind === "coding" ? { code: describeCode(s.code) } : {};
  s.turns.push({ speaker: "candidate", text, atMs: elapsed(), ...drawing });
  lineText.textContent = "";
  interviewerTurn();
}

function releaseMic() {
  take?.stop(false);
  take = null;
  chunks = [];
  carried = "";
  stopMeter();
  source?.disconnect();
  source = null;
  analyser = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

function leaveInterview() {
  run++;
  // finish() saves the board itself, and may have just removed the session: a late save would bring it back.
  clearTimeout(boardSave);
  stopAudio();
  releaseMic();
  runClock(false);
  clearInterval(clockTimer);
  api.keepAwake(false);
}

async function finish() {
  leaveInterview();
  const s = session!;
  s.elapsedMs = elapsed();
  s.endedAt = Date.now();
  // Ended before answering anything: nothing worth keeping.
  if (!s.turns.some((t) => t.speaker === "candidate")) {
    await api.sessions.remove(s.id);
    return home();
  }
  await api.sessions.save(s);
  await review(s);
}

async function review(s: Session) {
  // Also reached from the feedback screen, so make this the interview that End refers to.
  session = s;
  const current = ++run;
  interviewScreen.removeAttribute("data-board");
  $("board").hidden = true;
  $("code").hidden = true;
  show("interview");
  lineText.textContent = "";
  setPhase("reviewing");
  try {
    const shared = s.setup.kind === "system" ? describeBoard(s.board) : s.setup.kind === "coding" ? describeCode(s.code) : undefined;
    const feedback = await api.interview.review(s.setup, s.plan, s.turns, shared);
    if (current !== run) return;
    s.feedback = feedback;
    await api.sessions.save(s);
    showFeedback(s);
  } catch (error) {
    if (current === run) fail(error, () => review(s));
  }
}

retry.addEventListener("click", () => retryStep?.());
action("end").addEventListener("click", () => {
  if (phase === "reviewing") return;
  // The interview is over and only its review failed: leave with the transcript, feedback can come later.
  if (session?.endedAt) {
    run++;
    return showFeedback(session);
  }
  const answeredAny = session?.turns.some((t) => t.speaker === "candidate");
  if (answeredAny && !confirm("End the interview now and get your feedback?")) return;
  finish();
});
typedForm.addEventListener("submit", (e) => {
  e.preventDefault();
  doneAnswering();
});
// Enter sends a typed answer; Shift+Enter starts a new line.
typedInput.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  doneAnswering();
});

// ───────────────────────── Feedback ─────────────────────────

let shown: Session | null = null;
const feedbackBoard = createBoard($("fb-board"), { readOnly: true });
const feedbackCode = createCodePad($("fb-code"), { readOnly: true });

function showFeedback(s: Session) {
  shown = s;
  const fb = s.feedback;
  $("fb-meta").textContent = `${title(s.setup, s.plan)} · ${when(s.startedAt)}`;
  $("fb-verdict").textContent = fb ? VERDICT[fb.verdict] : "No feedback yet";
  const verdict = app.querySelector<HTMLElement>(".verdict")!;
  if (fb) verdict.dataset.verdict = fb.verdict;
  else delete verdict.dataset.verdict;
  $("fb-meter").hidden = !fb;
  [...$("fb-meter").children].forEach((step, i) => step.toggleAttribute("data-on", !!fb && i < VERDICT_LEVEL[fb.verdict]));
  $("fb-answers-section").hidden = !fb?.answers.length;
  $("fb-summary").textContent = fb?.summary ?? "The interview was saved before feedback finished.";
  fill($("fb-strengths"), fb?.strengths ?? []);
  fill($("fb-improvements"), fb?.improvements ?? []);
  app.querySelector<HTMLElement>(".pair")!.hidden = !fb;
  const drew = !!s.board?.nodes.length;
  $("fb-board-section").hidden = !drew;
  if (drew) requestAnimationFrame(() => feedbackBoard.load(s.board));
  const coded = !!s.code?.text.trim();
  $("fb-code-section").hidden = !coded;
  if (coded) feedbackCode.load(s.code);
  $("fb-answers").replaceChildren(
    ...(fb?.answers ?? []).map((a) => {
      const item = document.createElement("li");
      item.append(
        Object.assign(document.createElement("h3"), { textContent: a.question }),
        Object.assign(document.createElement("p"), { textContent: a.feedback }),
        Object.assign(document.createElement("blockquote"), { textContent: a.stronger_answer }),
      );
      return item;
    }),
  );
  $("fb-transcript").replaceChildren(
    ...s.turns.map((t: Turn) => {
      const item = document.createElement("li");
      item.dataset.speaker = t.speaker;
      item.append(
        Object.assign(document.createElement("b"), { textContent: t.speaker === "interviewer" ? "Interviewer" : "You" }),
        Object.assign(document.createElement("span"), { textContent: t.text }),
      );
      return item;
    }),
  );
  action("again").textContent = fb ? "Practice this again" : "Get feedback";
  show("feedback");
}

action("again").addEventListener("click", () => {
  if (!shown) return;
  if (!shown.feedback) return review(shown);
  newInterview(shown.setup.kind ?? "jd", shown.setup);
});
action("delete").addEventListener("click", async () => {
  if (!shown || !confirm("Delete this interview and its feedback?")) return;
  await api.sessions.remove(shown.id);
  home();
});

// ───────────────────────── Settings ─────────────────────────

const settingsForm = $<HTMLFormElement>("settings");
const select = (name: string) => settingsForm.querySelector<HTMLSelectElement>(`[name="${name}"]`)!;
const input = (name: string) => settingsForm.querySelector<HTMLInputElement>(`[name="${name}"]`)!;

// Models and voices are kept per provider, so switching provider and back doesn't lose a choice.
let draft = { models: {} as SettingsView["models"], voices: {} as SettingsView["voices"] };

function renderSettings(view: SettingsView) {
  draft = { models: { ...view.models }, voices: { ...view.voices } };
  select("llm").value = view.llm;
  select("tts").value = view.tts;
  select("stt").value = view.stt;
  input("ollamaUrl").value = view.ollamaUrl;
  for (const el of settingsForm.querySelectorAll<HTMLElement>("[data-key-status]")) {
    const status = view.keys[el.dataset.keyStatus as KeyName];
    el.textContent = status === "saved" ? "saved" : status === "environment" ? "from environment" : "";
  }
  renderChatGpt(view);
  for (const field of settingsForm.querySelectorAll<HTMLInputElement>("[data-key]")) {
    field.value = "";
    const status = view.keys[field.dataset.key as KeyName];
    field.placeholder = status === "missing" ? field.dataset.placeholder ?? "" : "Saved. Paste a new key to replace it";
  }
  syncProviders();
}

// Shows the model, voice and key fields that go with the chosen providers.
function syncProviders() {
  const llm = select("llm").value as LlmProvider;
  const tts = select("tts").value as TtsProvider;
  const model = input("model");
  model.value = draft.models[llm] ?? "";
  model.placeholder = MODEL_PRESETS[llm].model;
  const voice = input("voice");
  const voiced = tts !== "system";
  settingsForm.querySelector<HTMLElement>("[data-voice-field]")!.hidden = !voiced;
  voice.value = voiced ? draft.voices[tts] ?? "" : "";
  voice.placeholder = voiced ? DEFAULT_VOICES[tts] : "";
  for (const el of settingsForm.querySelectorAll<HTMLElement>("[data-show-for]")) el.hidden = el.dataset.showFor !== llm;
  const needed = neededKeys(llm, tts, select("stt").value);
  // Every key field always shows, in a fixed order; the ones the chosen providers use are marked.
  for (const el of settingsForm.querySelectorAll<HTMLElement>("[data-provider]"))
    el.toggleAttribute("data-in-use", needed.has(el.dataset.provider as KeyName));
}

// ChatGPT sign-in state. The welcome note shows once, after the first sign-in.
function renderChatGpt(view: SettingsView) {
  const status = view.chatgpt;
  const box = $("chatgpt");
  const signedIn = status?.signedIn === true;
  box.querySelector<HTMLElement>("[data-chatgpt-status]")!.textContent = !status
    ? "Sign in with ChatGPT isn't available here."
    : signedIn
      ? `Using ChatGPT plan${status.email ? ` · signed in as ${status.email}` : ""}. Voice still uses the providers below.`
      : "Run the interviewer on your ChatGPT Plus or Pro plan, with no API key. Voice still uses the providers below.";
  box.querySelector<HTMLElement>("[data-chatgpt-welcome]")!.hidden = !signedIn || status.welcomed;
  action("chatgpt-sign-in").hidden = signedIn || !status;
  action("chatgpt-sign-out").hidden = !signedIn;
  action("chatgpt-usage").hidden = !signedIn;
}

// Not disabled while waiting: if the browser tab was closed, a second click starts over, and only
// the latest attempt reports back.
let signInAttempt = 0;
action("chatgpt-sign-in").addEventListener("click", async () => {
  const button = action("chatgpt-sign-in");
  const attempt = ++signInAttempt;
  setError($("settings-error"), null);
  button.textContent = "Waiting for your browser… (click to start over)";
  try {
    // Choosing ChatGPT and signing in go together: save the choice so the interviewer uses it.
    await api.settings.set({ llm: "chatgpt" });
    const view = await api.chatgpt.signIn();
    if (attempt === signInAttempt) renderChatGpt(view);
  } catch (error) {
    if (attempt === signInAttempt) setError($("settings-error"), error);
  } finally {
    if (attempt === signInAttempt) button.textContent = "Sign in with ChatGPT";
  }
});
action("chatgpt-sign-out").addEventListener("click", async () => {
  try {
    renderChatGpt(await api.chatgpt.signOut());
  } catch (error) {
    setError($("settings-error"), error);
  }
});
action("chatgpt-welcomed").addEventListener("click", async () => {
  $("chatgpt").querySelector<HTMLElement>("[data-chatgpt-welcome]")!.hidden = true;
  await api.chatgpt.welcomed();
});
action("chatgpt-usage").addEventListener("click", () => api.chatgpt.manageUsage());

async function openSettings(notice?: string) {
  setError($("settings-error"), notice ?? null);
  $("saved").hidden = true;
  for (const field of settingsForm.querySelectorAll<HTMLInputElement>("[data-key]")) field.dataset.placeholder ??= field.placeholder;
  renderSettings(await api.settings.get());
  show("settings");
  // The error line sits below the keys: bring a notice into view.
  if (notice) $("settings-error").scrollIntoView({ block: "center" });
}

settingsForm.addEventListener("input", (e) => {
  const target = e.target as HTMLInputElement;
  if (target.name === "model") draft.models[select("llm").value as LlmProvider] = target.value;
  if (target.name === "voice") draft.voices[select("tts").value as TtsProvider] = target.value;
});

settingsForm.addEventListener("change", (e) => {
  if ((e.target as HTMLElement).matches("select")) syncProviders();
});

settingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  setError($("settings-error"), null);
  try {
    let view = await api.settings.set({
      llm: select("llm").value as SettingsView["llm"],
      tts: select("tts").value as SettingsView["tts"],
      stt: select("stt").value as SettingsView["stt"],
      models: draft.models,
      voices: draft.voices,
      ollamaUrl: input("ollamaUrl").value,
    });
    for (const field of settingsForm.querySelectorAll<HTMLInputElement>("[data-key]"))
      if (field.value.trim()) view = await api.settings.setKey(field.dataset.key as KeyName, field.value);
    renderSettings(view);
    $("saved").hidden = false;
  } catch (error) {
    setError($("settings-error"), error);
  }
});

// ───────────────────────── Navigation ─────────────────────────

for (const pick of app.querySelectorAll<HTMLButtonElement>("[data-kind-pick]"))
  pick.addEventListener("click", () => newInterview(pick.dataset.kindPick as Kind));
action("settings").addEventListener("click", () => openSettings());
for (const back of app.querySelectorAll<HTMLButtonElement>('[data-action="home"]')) back.addEventListener("click", home);

// ───────────────────────── Updates ─────────────────────────

function renderUpdate(state: UpdateState) {
  const box = $("update");
  box.hidden = state.status === "none";
  if (state.status === "none") return;
  $("update-text").textContent =
    state.status === "ready"
      ? `KrackLoop ${state.version} is ready.`
      : state.status === "downloading"
        ? `Downloading KrackLoop ${state.version}…`
        : `KrackLoop ${state.version} is available.`;
  const button = $("update-action");
  button.hidden = state.status === "downloading";
  button.textContent = state.status === "ready" ? "Restart to update" : "Download";
}

api.updates.onChange(renderUpdate);
api.updates.state().then(renderUpdate, () => {});
$("update-action").addEventListener("click", () => api.updates.install());

export const startPractice = home;
