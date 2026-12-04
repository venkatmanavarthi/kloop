import type { Board } from "./board";
import { platform } from "./platform";

export type Focus = "mixed" | "behavioral" | "technical";
// jd: an interview for a specific posting. tech: a deep technical interview on one technology.
// system: a system design interview.
export type Kind = "jd" | "tech" | "system";
export type Level = "junior" | "mid" | "senior" | "staff";

// What the candidate is preparing for. jd needs a role or a job description, tech a topic;
// system's problem is optional (the interviewer picks one). Sessions saved before kinds existed have none: they're jd.
export type Setup = {
  kind?: Kind;
  role: string;
  company: string;
  jobDescription: string;
  focus: Focus;
  topic?: string;
  level?: Level;
  problem?: string;
  minutes: number;
};

// atMs: interview-clock time when the candidate finished this answer (candidate turns only).
// board: the whiteboard as text at that moment (system design only), so the interviewer sees what was drawn.
// drawn: the interviewer's whiteboard blocks (JSON), kept out of `text` so they're never shown or spoken.
export type Turn = { speaker: "interviewer" | "candidate"; text: string; atMs?: number; board?: string; drawn?: string[] };

// Drafted once at the start, so the interview has a real structure and timing.
export type Plan = {
  interviewer_name: string;
  interviewer_title: string;
  // System design only: the problem as the interviewer poses it, kept so a resumed interview keeps it.
  problem?: string;
  // The kinds of interviewer for this interview (keys of MANNERS in interviewer.ts) and the minute each takes over, picked at random.
  manners?: { from: number; kind: string }[];
  sections: { name: string; minutes: number; goal: string }[];
};

export type Verdict = "needs work" | "getting there" | "ready" | "strong";

export type Feedback = {
  verdict: Verdict;
  summary: string;
  strengths: string[];
  improvements: string[];
  answers: { question: string; feedback: string; stronger_answer: string }[];
};

export type Session = {
  id: string;
  startedAt: number;
  setup: Setup;
  plan: Plan | null;
  turns: Turn[];
  // Interview-clock time. Saved with every turn so an interview can resume.
  elapsedMs: number;
  // System design only: the shared whiteboard.
  board?: Board;
  endedAt: number | null;
  feedback: Feedback | null;
};

const KEEP = 200;
const FILE = "sessions.json";

async function load(): Promise<Session[]> {
  try {
    const saved = JSON.parse((await platform().read(FILE)) ?? "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

// Every change reads, edits and writes the history as one queued step, so two changes (a debounced
// whiteboard save and a delete, say) can never interleave and undo each other. The platform writes
// each file in one step, so a crash never leaves a truncated history.
let queue: Promise<unknown> = Promise.resolve();
function update(change: (sessions: Session[]) => Session[]): Promise<void> {
  const next = queue.then(async () => platform().write(FILE, JSON.stringify(change(await load()))));
  // One failed write shouldn't fail every write after it.
  queue = next.catch(() => {});
  return next;
}

export const listSessions = () => queue.then(load);

export const saveSession = (session: Session) =>
  update((sessions) =>
    [session, ...sessions.filter((s) => s.id !== session.id)].sort((a, b) => b.startedAt - a.startedAt).slice(0, KEEP),
  );

export const removeSession = (id: string) => update((sessions) => sessions.filter((s) => s.id !== id));
