import { ipcMain, type WebContents } from "electron";
import { z } from "zod";
import { describeBoard, type BoardOps } from "./board";
import { generate, stream, type Message } from "./models";
import type { Feedback, Plan, Setup, Turn } from "./sessions";

// A language model (Claude by default; see models.ts) plays the interviewer for a real-length interview (up to 45 minutes): it drafts a plan,
// runs the conversation one spoken line at a time against the clock, then reviews the whole thing.

// System design interviewers draw by writing JSON between these tags; it's taken out before speech.
const BOARD_OPEN = "<board>";
const BOARD_CLOSE = "</board>";

// The model ends its closing line with this marker. Plain streamed text (not JSON) lets the first
// sentence reach text-to-speech while the rest is still being written.
const END = "[[END]]";

const PlanSchema = z.object({
  interviewer_name: z.string().describe("A first name for the interviewer."),
  interviewer_title: z.string().describe("The interviewer's job title, as it would be for this kind of interview."),
  problem: z
    .string()
    .describe("System design interviews only: the design problem, in one sentence as the interviewer will pose it. Empty for other interviews."),
  sections: z.array(
    z.object({
      name: z.string(),
      minutes: z.number(),
      goal: z.string().describe("What the interviewer wants to learn in this section and how."),
    }),
  ),
});

const Review = z.object({
  verdict: z.enum(["needs work", "getting there", "ready", "strong"]),
  summary: z.string(),
  strengths: z.array(z.string()),
  improvements: z.array(z.string()),
  answers: z.array(z.object({ question: z.string(), feedback: z.string(), stronger_answer: z.string() })),
});

const FOCUS = {
  mixed: "a realistic mix of behavioural questions and questions that test the skills the role needs",
  behavioral: "behavioural questions about past experience",
  technical: "questions and scenarios that test the knowledge and skills the role needs",
};

const LEVEL = { junior: "junior", mid: "mid-level", senior: "senior", staff: "staff or principal" };

const kindOf = (setup: Setup) => setup.kind ?? "jd";
const levelOf = (setup: Setup) => LEVEL[setup.level ?? "mid"];

// Every kind can come with a job description: technical and design rounds then lean toward what that role does.
const posting = (setup: Setup) =>
  setup.jobDescription && `Job description (tailor the interview to what this role needs):\n${setup.jobDescription}`;

function describe(setup: Setup, plan?: Plan) {
  const kind = kindOf(setup);
  const lines =
    kind === "tech"
      ? [`Interview type: technical deep dive`, `Technology: ${setup.topic}`, `Candidate level: ${levelOf(setup)}`, posting(setup)]
      : kind === "system"
        ? [
            `Interview type: system design`,
            `Candidate level: ${levelOf(setup)}`,
            (plan?.problem || setup.problem) && `Design problem: ${plan?.problem || setup.problem}`,
            posting(setup),
          ]
        : [
            setup.role ? `Role: ${setup.role}` : "Role: not given; infer it from the job description.",
            setup.company && `Company: ${setup.company}`,
            setup.jobDescription && `Job description:\n${setup.jobDescription}`,
          ];
  return lines.filter(Boolean).join("\n");
}

const PLANNER = (setup: Setup) => {
  const m = setup.minutes;
  const split = `Split the time into sections whose minutes add up to exactly ${m}.`;
  switch (kindOf(setup)) {
    case "tech":
      return `You design realistic technical interviews. Plan a ${m}-minute spoken technical interview on ${setup.topic} for a ${levelOf(setup)} engineer, the way a strong engineering team would run it.

${describe(setup)}

The interview is voice only, with no shared editor, so plan questions that work out loud: how things work under the hood, why they behave as they do, how the candidate would approach a practical problem, debug a realistic failure, or choose between alternatives. Pitch the difficulty at the ${levelOf(setup)} level. If there's a job description, focus on how this role would use ${setup.topic} day to day. Leave the problem field empty.

${split} Start with a short introduction, warm up with fundamentals, spend most of the time on progressively deeper topics and at least one practical scenario, and end with time for the candidate's questions and a close. Each goal should name the specific concepts and scenarios to cover.`;
    case "system":
      return `You design realistic system design interviews. Plan a ${m}-minute system design interview for a ${levelOf(setup)} engineer.

${describe(setup)}

${setup.problem ? "Use the given design problem, restated as one clear sentence, in the problem field." : `Choose a design problem scoped to fit ${m} minutes and the ${levelOf(setup)} level, and put it in the problem field as one clear sentence. If there's a job description, pick a problem from that company's domain that this role would plausibly own; otherwise pick a well-known one.`}

${split} Use the sections a real system design interview has: a short introduction and the problem, requirements and scale estimates, high-level design, a deep dive, then scaling, reliability and trade-offs, and finally the candidate's questions and a close. Each goal should name what to probe for this problem specifically (for example the data model, the hardest component, the bottleneck at scale).`;
    default:
      return `You design realistic job interviews. Plan a ${m}-minute interview the way it would actually be run for this role at a company like this, with ${FOCUS[setup.focus ?? "mixed"]}.

${describe(setup)}

Choose who would realistically conduct it. Leave the problem field empty. ${split} Start with a short introduction, end with time for the candidate's questions and a close, and give the middle to the topics that matter most for this role. Each goal should name the specific topics or scenarios to cover, so the interviewer can ask concrete questions.`;
  }
};

const STYLE = {
  jd: `- Dig into answers the way real interviewers do: ask for specifics (what they personally did, why, what happened, numbers), probe vague or rehearsed answers, and occasionally challenge politely. Usually one or two follow-ups before moving on.
- When the candidate asks about the role, team or company, answer in character with plausible, general details; don't present specific facts about a real company as certain.`,
  tech: `- Ask concrete technical questions. When an answer is right, go a level deeper: why it works, what happens underneath, edge cases, what they'd do differently at scale. When it's vague or wrong, probe once, then move on without correcting them or giving the answer away.
- It's a spoken interview: never ask them to write out code. Asking them to describe how they'd implement something is fine.`,
  system: `- Pose the design problem early and plainly, then let the candidate drive.
- You share a whiteboard. The candidate draws boxes, arrows and notes on it as they talk, and every system note shows what's on it now, with ids. Ask them to sketch the design as they go, refer to what they drew naturally ("that queue between the API and the workers"), and notice when what they say and what they drew disagree.
- You can draw too, like an interviewer picking up a marker, by putting a block anywhere in your reply: ${BOARD_OPEN}{"note": "...", "highlight": ["n3"], "add": [{"id": "i1", "label": "...", "near": "n2"}], "connect": [{"from": "n1", "to": "i1", "label": "..."}]}${BOARD_CLOSE}. It's drawn, not read aloud. Every key is optional; refer to existing things by id, and start the ids of boxes you add with "i". Use it the way a real interviewer would, sparingly: write the requirements and numbers you give as a note, highlight the component you're asking about, and only add boxes when giving a hint.
- When they ask clarifying questions, answer like a real interviewer with concrete numbers (users, requests per second, data size, latency targets). If they skip requirements or estimates, nudge them back.
- Push on what matters: bottlenecks, failure modes, consistency, caching, partitioning and the trade-offs of their choices. Don't design it for them; a small hint is fine if they're stuck for a while.`,
};

const INTERVIEWER = (setup: Setup, plan: Plan) => {
  const kind = kindOf(setup);
  const sections = plan.sections.map((s, i) => `${i + 1}. ${s.name} (${s.minutes} min): ${s.goal}`).join("\n");
  const what =
    kind === "tech"
      ? `a realistic ${setup.minutes}-minute technical interview on ${setup.topic}`
      : kind === "system"
        ? `a realistic ${setup.minutes}-minute system design interview`
        : `a realistic ${setup.minutes}-minute interview with a candidate for the role below`;
  return `You are ${plan.interviewer_name}, ${plan.interviewer_title}${kind === "jd" && setup.company ? ` at ${setup.company}` : ""}. You are conducting ${what}. It is practice for them, so make it feel exactly like the real thing.

${describe(setup, plan)}

Your plan:
${sections}

Run the interview like an experienced interviewer:
- Open with a brief, friendly greeting, introduce yourself and outline the format in a sentence, then ease in.
- Ask one question at a time and let the candidate do most of the talking.
${STYLE[kind]}
- Adjust difficulty to how the candidate is doing, and signpost when you move to a new section.
- Stay in character: don't coach, praise or grade answers; brief neutral acknowledgements are fine.
- The candidate's answers end when they go quiet for a few seconds, so an answer may stop mid-thought while they think. If it seems cut off or unfinished, say something short like "Take your time, go on" instead of moving on.

Timing: system clock notes tell you how much time has passed; the candidate can't see them. Keep to the plan's timing, moving on from a section when its time is used even if you had more to ask. When the notes say to wrap up, move to the candidate's questions and then close. If the candidate asks to stop early, close politely. End your closing line, and only that line, with ${END}.

Everything you write is read aloud the moment you write it, so reply with only the words you'd say: plain spoken sentences, no stage directions, lists, markdown, code or emoji${kind === "system" ? " (whiteboard blocks excepted)" : ""}. Keep each turn short, usually one to three sentences.`;
};

const REVIEWER = (setup: Setup, plan: Plan | null, board?: string) => {
  const note = "The transcript comes from speech-to-text, so ignore filler words and transcription slips.";
  const common = "Be specific and honest, and refer to what the candidate actually said. Keep strengths and improvements to the three most important each.";
  switch (kindOf(setup)) {
    case "tech":
      return `You are a senior engineer who interviews for ${setup.topic}, reviewing a candidate's practice technical interview so they can prepare for the real one. ${note}

${describe(setup)}

${common} Judge technical accuracy, depth and clarity for the ${levelOf(setup)} level, and give the verdict for how ready they are for a real ${setup.topic} interview at that level. Pick the main technical questions (at most twelve; skip greetings, and use follow-up answers when judging the main answer). For each, say what was right, what was wrong or missing, and write a strong model answer: technically correct, concise, the way a strong candidate would say it out loud.`;
    case "system":
      return `You are a staff engineer who runs system design interviews, reviewing a candidate's practice system design interview so they can prepare for the real one. ${note}

${describe(setup, plan ?? undefined)}
${board ? `\nThe whiteboard at the end of the interview:\n${board}\n` : ""}
${common} Judge requirements gathering, estimates, the high-level design (as said and as drawn), the deep dive, scalability and reliability, trade-offs and communication for the ${levelOf(setup)} level, and give the verdict for how ready they are for a real system design interview at that level. For the answers, take the main questions and stages of the interview in order (at most twelve). For each, give feedback on what they proposed and what they missed, and describe what a strong candidate would have said at that point, in plain spoken sentences.`;
    default:
      return `You are an experienced hiring manager reviewing a candidate's practice interview, to help them prepare for the real one. ${note}

${describe(setup)}

${common} Give the verdict for how ready they are for a real interview for this role. Pick the main questions the interviewer asked (at most twelve; skip greetings and follow-ups, but use follow-up answers when judging the main answer). For each, give feedback and write a stronger answer in the candidate's own voice using only facts they mentioned, marking anything they'd need to fill in with square brackets.`;
  }
};

const transcript = (turns: Turn[]) =>
  turns.map((t) => `${t.speaker === "interviewer" ? "Interviewer" : "Candidate"}: ${t.text}`).join("\n\n");

const clockTime = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// A note for the interviewer after each answer: elapsed time, the section the plan expects now,
// and a nudge to wrap up near the end. Built only from saved values, so the same turn always renders
// the same text and the conversation's cached prefix stays valid.
function clockNote(atMs: number, setup: Setup, plan: Plan) {
  const minutes = atMs / 60000;
  const left = setup.minutes - minutes;
  let end = 0;
  const section = plan.sections.find((s) => (end += s.minutes) > minutes) ?? plan.sections.at(-1);
  const parts = [
    `Clock: ${clockTime(atMs)} of ${setup.minutes}:00 elapsed, about ${Math.max(0, Math.round(left))} minutes left.`,
    section && `The plan has you in "${section.name}" now.`,
  ];
  if (left <= 0) parts.push("Time is up: thank the candidate and close the interview now.");
  else if (left <= 3) parts.push("Wrap up now: if you haven't already, invite the candidate's questions, then close.");
  else if (left <= 7) parts.push("Start moving toward the candidate's questions.");
  return parts.filter(Boolean).join(" ");
}

// The conversation as alternating messages plus a clock note after each answer. It only ever
// grows at the end, so every earlier turn stays in the prompt cache.
function history(setup: Setup, plan: Plan, turns: Turn[]): Message[] {
  const messages: Message[] = [
    { role: "user", content: "(The candidate has joined the call.)" },
    { role: "system", content: clockNote(0, setup, plan) },
  ];
  for (const turn of turns) {
    if (turn.speaker === "interviewer") {
      // Put its drawing back, so the model sees that it draws and keeps doing so.
      const drawn = (turn.drawn ?? []).map((block) => `${BOARD_OPEN}${block}${BOARD_CLOSE}`).join("");
      messages.push({ role: "assistant", content: drawn ? `${turn.text} ${drawn}` : turn.text });
    } else {
      messages.push({ role: "user", content: turn.text });
      const note = clockNote(turn.atMs ?? 0, setup, plan);
      messages.push({ role: "system", content: turn.board ? `${note}\n${turn.board}` : note });
    }
  }
  return messages;
}

// Splits streamed text into speakable sentences as soon as each one is complete. The 12-character
// minimum keeps abbreviations like "Dr." and very short sentences attached to what follows.
const SENTENCE = /^(.{12,}?[.!?…]+["'”’)]*)\s+/s;

export type LineEvent =
  | { id: string; type: "sentence"; text: string }
  | { id: string; type: "board"; ops: BoardOps }
  | { id: string; type: "end"; text: string; done: boolean; drawn: string[] }
  | { id: string; type: "error"; message: string };

// Takes complete whiteboard blocks out of streamed text. Returns what can be spoken now and what has
// to wait (an unfinished block, or a tag cut off mid-way).
function takeBlocks(raw: string, onBlock: (json: string) => void): { speak: string; rest: string } {
  let speak = "";
  for (;;) {
    const open = raw.indexOf(BOARD_OPEN);
    if (open < 0) {
      // Hold back a trailing "<boa…" that may become a tag with the next delta.
      let keep = 0;
      for (let n = Math.min(BOARD_OPEN.length - 1, raw.length); n > 0; n--)
        if (BOARD_OPEN.startsWith(raw.slice(-n))) {
          keep = n;
          break;
        }
      return { speak: speak + raw.slice(0, raw.length - keep), rest: raw.slice(raw.length - keep) };
    }
    const close = raw.indexOf(BOARD_CLOSE, open);
    if (close < 0) return { speak: speak + raw.slice(0, open), rest: raw.slice(open) };
    speak += raw.slice(0, open);
    onBlock(raw.slice(open + BOARD_OPEN.length, close).trim());
    raw = raw.slice(close + BOARD_CLOSE.length);
  }
}

const running = new Map<string, { abort(): void }>();

async function streamLine(sender: WebContents, id: string, setup: Setup, plan: Plan, turns: Turn[]) {
  const send = (event: LineEvent) => !sender.isDestroyed() && sender.send("interview:event", event);
  let buffer = "";
  let pending = "";
  let spoken = "";
  const drawn: string[] = [];
  const onBlock = (json: string) => {
    try {
      const ops: unknown = JSON.parse(json);
      // Only an object is a drawing; `null`, a string or a list would break the board.
      if (!ops || typeof ops !== "object" || Array.isArray(ops)) return;
      drawn.push(JSON.stringify(ops));
      send({ id, type: "board", ops: ops as BoardOps });
    } catch {
      // A malformed drawing is dropped; the spoken line still stands.
    }
  };
  const take = (delta: string) => {
    const { speak, rest } = takeBlocks(pending + delta, onBlock);
    pending = rest;
    buffer += speak;
    spoken += speak;
  };
  const flush = (all: boolean) => {
    let match;
    while ((match = SENTENCE.exec(buffer))) {
      send({ id, type: "sentence", text: match[1]!.trim() });
      buffer = buffer.slice(match[0].length);
    }
    if (all) {
      const rest = buffer.replace(END, "").trim();
      if (rest) send({ id, type: "sentence", text: rest });
      buffer = "";
    }
  };
  const controller = new AbortController();
  running.set(id, controller);
  try {
    const full = await stream(
      INTERVIEWER(setup, plan),
      history(setup, plan, turns),
      (delta) => {
        take(delta);
        flush(false);
      },
      controller.signal,
    );
    // An unclosed block at the very end is dropped rather than read aloud.
    pending = "";
    flush(true);
    send({ id, type: "end", text: spoken.replace(END, "").replace(/\s+/g, " ").trim(), done: full.includes(END), drawn });
  } catch (error) {
    if (controller.signal.aborted) return;
    send({ id, type: "error", message: error instanceof Error ? error.message : String(error) });
  } finally {
    running.delete(id);
  }
}

export function registerInterviewer() {
  ipcMain.handle("interview:plan", async (_e, setup: Setup): Promise<Plan> => {
    const plan = await generate<Plan>(PLANNER(setup), "Plan the interview.", PlanSchema, "low");
    if (!plan.problem?.trim()) delete plan.problem;
    // Keep the sections' total equal to the interview length, whatever the model's arithmetic.
    const total = plan.sections.reduce((sum, s) => sum + s.minutes, 0) || 1;
    for (const s of plan.sections) s.minutes = Math.max(1, Math.round((s.minutes * setup.minutes) / total));
    // Rounding can leave it a minute or two off: settle the difference on the longest section.
    const longest = plan.sections.reduce<Plan["sections"][number] | undefined>((a, s) => (!a || s.minutes > a.minutes ? s : a), undefined);
    if (longest) longest.minutes = Math.max(1, longest.minutes + setup.minutes - plan.sections.reduce((sum, s) => sum + s.minutes, 0));
    return plan;
  });

  // Fire and forget: sentences and the end arrive as "interview:event" messages.
  ipcMain.handle("interview:next", (event, id: string, setup: Setup, plan: Plan, turns: Turn[]) => {
    streamLine(event.sender, id, setup, plan, turns);
  });

  ipcMain.handle("interview:cancel", (_e, id: string) => running.get(id)?.abort());

  ipcMain.handle("interview:review", (_e, setup: Setup, plan: Plan | null, turns: Turn[], board?: string): Promise<Feedback> =>
    generate<Feedback>(REVIEWER(setup, plan, board), `Transcript:\n\n${transcript(turns)}`, Review, "medium"),
  );
}
