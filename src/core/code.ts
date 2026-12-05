// The shared editor of a coding interview: the candidate's code, plus what the interviewer has put
// beside it (the problem, notes and examples, and comments pinned to lines). Shared by the main
// process and the page, so it imports nothing at runtime.

export type CodeComment = { from: number; to: number; text: string };

export type CodePad = {
  language: string;
  text: string;
  // The interviewer's notes, oldest first: the problem statement, examples, changed requirements.
  notes: string[];
  // The interviewer's comments on lines of the candidate's code (1-based, inclusive).
  comments: CodeComment[];
  // The output of the last run, when the language can run in the app.
  output?: string;
};

// What the interviewer writes inside <board>…</board> during a coding interview. Every key is optional.
export type CodeOps = {
  note?: string;
  // Starting code (a function signature, say). Only used while the editor is still empty.
  starter?: string;
  comment?: { from: number; to?: number; text?: string }[];
  // Clears the interviewer's earlier line comments, once they've been dealt with.
  clear_comments?: boolean;
};

export const emptyCode = (language = "Python"): CodePad => ({ language, text: "", notes: [], comments: [] });

/** Applies the interviewer's ops to a pad, returning a new pad. */
export function applyCodeOps(pad: CodePad, ops: CodeOps): CodePad {
  const next: CodePad = { ...pad, notes: [...pad.notes], comments: [...pad.comments] };
  if (typeof ops.note === "string" && ops.note.trim()) next.notes.push(ops.note.trim());
  if (typeof ops.starter === "string" && ops.starter.trim() && !next.text.trim()) next.text = ops.starter.replace(/\s+$/, "") + "\n";
  if (ops.clear_comments) next.comments = [];
  const lines = Math.max(1, next.text.split("\n").length);
  for (const c of Array.isArray(ops.comment) ? ops.comment : []) {
    const from = Math.min(lines, Math.max(1, Math.round(Number(c?.from) || 0)));
    if (!Number(c?.from)) continue;
    const to = Math.min(lines, Math.max(from, Math.round(Number(c.to) || from)));
    next.comments.push({ from, to, text: typeof c.text === "string" ? c.text.trim() : "" });
  }
  return next;
}

/** The editor as text, for the interviewer to read: numbered lines, so it can point at them. */
export function describeCode(pad: CodePad | undefined): string {
  if (!pad || !pad.text.trim()) return `Editor (${pad?.language ?? "code"}): empty.`;
  const lines = pad.text.replace(/\s+$/, "").split("\n");
  const width = String(lines.length).length;
  const numbered = lines.map((line, i) => `${String(i + 1).padStart(width)} | ${line}`).join("\n");
  const parts = [`Editor now (${pad.language}, ${lines.length} lines):\n${numbered}`];
  if (pad.output !== undefined) parts.push(`Output of the candidate's last run:\n${pad.output.slice(0, 2000) || "(no output)"}`);
  return parts.join("\n");
}
