// A stand-in for the real preload (window.krackloop) with sample interviews, so the website's
// screenshots show the app with realistic content and no API keys. Used only by scripts/screenshots.ts.
import { contextBridge } from "electron";

const now = Date.now();
const day = 86_400_000;

const board = {
  nodes: [
    { id: "n1", kind: "box", x: 40, y: 120, label: "Clients", by: "candidate" },
    { id: "n2", kind: "box", x: 280, y: 120, label: "API gateway", by: "candidate" },
    { id: "n3", kind: "box", x: 520, y: 120, label: "Shortener service", by: "candidate" },
    { id: "n4", kind: "box", x: 520, y: 300, label: "Postgres (sharded by hash)", by: "candidate" },
    { id: "i1", kind: "box", x: 760, y: 120, label: "Redis cache", by: "interviewer" },
    { id: "n5", kind: "box", x: 280, y: 300, label: "ID range allocator", by: "candidate" },
    { id: "note1", kind: "note", x: 40, y: 440, label: "100M new URLs a day, reads 10:1 over writes, p99 redirect under 50 ms", by: "interviewer" },
  ],
  edges: [
    { id: "e1", from: "n1", to: "n2", label: "", by: "candidate" },
    { id: "e2", from: "n2", to: "n3", label: "POST /urls", by: "candidate" },
    { id: "e3", from: "n3", to: "n4", label: "", by: "candidate" },
    { id: "e4", from: "n3", to: "i1", label: "read-through", by: "interviewer" },
    { id: "e5", from: "n3", to: "n5", label: "next block", by: "candidate" },
  ],
};

const plan = {
  interviewer_name: "Maya",
  interviewer_title: "Staff Software Engineer",
  problem: "Design a URL shortener.",
  sections: [
    { name: "Introduction and problem", minutes: 5, goal: "" },
    { name: "Requirements and estimates", minutes: 8, goal: "" },
    { name: "High-level design", minutes: 12, goal: "" },
    { name: "Deep dive", minutes: 12, goal: "" },
    { name: "Questions and close", minutes: 8, goal: "" },
  ],
};

const feedback = {
  verdict: "ready",
  summary:
    "You ran this like a real system design round: you pinned down scale before drawing anything, kept the read and write paths separate, and defended your choices under pressure. The deep dive on ID generation was the strongest part. Quantify storage earlier and say more about what happens when the cache fails.",
  strengths: [
    "Clarified scale and latency targets before proposing anything",
    "Clean split between the write path and the cached read path",
    "Range-based ID allocation avoided collisions without a coordination hot spot",
  ],
  improvements: [
    "Do the storage maths early: 100M a day is about 18 TB over five years",
    "Name the failure modes of the cache and how redirects degrade",
    "Mention analytics as an async side path, not part of the redirect",
  ],
  answers: [
    {
      question: "How would you generate the short codes?",
      feedback: "You started with hashing, spotted the collision problem yourself, and moved to pre-allocated ID ranges. Good recovery, and you explained why it scales.",
      stronger_answer:
        "Each service instance leases a block of a million IDs from an allocator and base62-encodes them, so codes are unique without checking the database, and a crashed instance only wastes the rest of its block.",
    },
    {
      question: "Reads outnumber writes ten to one. How do you keep redirects fast?",
      feedback: "Adding a read-through cache was the right call. You didn't say how you'd size it or what gets evicted.",
      stronger_answer:
        "Popular links follow a power law, so a Redis cache holding the hottest 20% of codes with LRU eviction serves most redirects from memory; misses fall through to the sharded store and populate the cache.",
    },
  ],
};

const turns = [
  { speaker: "interviewer", text: "Hi, I'm Maya. Today let's design a URL shortener, something like bit.ly. Where would you like to start?" },
  { speaker: "candidate", text: "I'd like to pin down scale first. How many new links a day, and what's the read to write ratio?", atMs: 60_000 },
  { speaker: "interviewer", text: "Say a hundred million new links a day, reads about ten to one over writes, and redirects should be under fifty milliseconds at p99." },
];

const setup = (kind: string, extra: object) => ({ kind, role: "", company: "", jobDescription: "", focus: "mixed", level: "senior", minutes: 45, ...extra });

const sessions = [
  { id: "a", startedAt: now - 2 * 3_600_000, setup: setup("system", { problem: "Design a URL shortener" }), plan, turns, elapsedMs: 2_580_000, board, endedAt: now - 3_600_000, feedback },
  { id: "b", startedAt: now - day, setup: setup("jd", { role: "Senior Backend Engineer", company: "Northwind", minutes: 30 }), plan: null, turns: turns.slice(0, 1), elapsedMs: 120_000, endedAt: null, feedback: null },
  { id: "c", startedAt: now - 3 * day, setup: setup("tech", { topic: "Kubernetes", level: "mid", minutes: 30 }), plan: null, turns, elapsedMs: 1_800_000, endedAt: now - 3 * day, feedback: { ...feedback, verdict: "getting there" } },
  { id: "d", startedAt: now - 5 * day, setup: setup("jd", { role: "Staff Frontend Engineer", company: "Contoso", minutes: 30 }), plan: null, turns, elapsedMs: 1_800_000, endedAt: now - 5 * day, feedback: { ...feedback, verdict: "strong" } },
  { id: "e", startedAt: now - 8 * day, setup: setup("tech", { topic: "React", level: "senior" }), plan: null, turns, elapsedMs: 2_700_000, endedAt: now - 8 * day, feedback: { ...feedback, verdict: "needs work" } },
];

// The capture script flips this to show the system design interview mid-way instead of its feedback.
let interviewing = false;
const listed = () =>
  interviewing ? [{ ...sessions[0]!, endedAt: null, feedback: null, elapsedMs: 1_140_000 }, ...sessions.slice(1)] : sessions;

const keys = { anthropic: "saved", openai: "saved", gemini: "missing", openrouter: "missing", groq: "missing", deepgram: "missing", elevenlabs: "saved", cartesia: "missing" };
const settings = { llm: "anthropic", models: {}, voices: {}, ollamaUrl: "", stt: "openai", tts: "elevenlabs", keys, chatgpt: { signedIn: false, email: null, welcomed: false } };

const never = new Promise<never>(() => {});

contextBridge.exposeInMainWorld("krackloop", {
  onboarding: { state: async () => ({ platform: "darwin", completed: true, step: null }), save: async () => {} },
  screen: { status: async () => "granted", openSettings: async () => {}, closeHelper: async () => {} },
  notifications: { test: async () => true, openSettings: async () => {}, onClick: () => {} },
  helper: { info: async () => ({ name: "KrackLoop", icon: "" }), startDrag() {}, close: async () => {} },
  sessions: { list: async () => listed(), save: async () => {}, remove: async () => {} },
  settings: { get: async () => settings, set: async () => settings, setKey: async () => settings },
  interview: {
    plan: async () => plan,
    next: () => () => {},
    review: () => never,
  },
  keepAwake: async () => {},
  speech: { requestMic: async () => true, transcribe: () => never, speak: () => never },
  relaunch: async () => {},
  updates: { state: async () => ({ status: "none" }), onChange: () => {}, install: async () => {} },
});

contextBridge.exposeInMainWorld("screenshots", { interview: () => (interviewing = true) });
