import { z } from "zod";
import type { BoardOps } from "./board";
import type { CodeOps } from "./code";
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
    .describe("System design and coding interviews only: the problem, as the interviewer will pose it (for coding, the full statement with an example or two). Empty for other interviews."),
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
  mixed: "a realistic mix of behavioral questions and questions that test the skills the role needs",
  behavioral: "behavioral questions about past experience",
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
      : kind === "coding"
        ? [
            `Interview type: live coding`,
            `Language: ${setup.language || "the candidate's choice"}`,
            `Candidate level: ${levelOf(setup)}`,
            (plan?.problem || setup.problem) && `Coding problem: ${plan?.problem || setup.problem}`,
            posting(setup),
          ]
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

${split} Start with a short introduction, warm up with fundamentals, spend most of the time on progressively deeper topics and at least one practical scenario, and end with time for the candidate's questions and a close. Each goal should name the specific concepts and scenarios to cover. Pitch it at the hardest real interviews at this level, and a notch above. Goals are areas to explore, not questions to read out: the interviewer will build each question from the candidate's answers.`;
    case "coding":
      return `You design realistic coding interviews. Plan a ${m}-minute live coding interview in ${setup.language || "a language of the candidate's choice"} for a ${levelOf(setup)} engineer, the way a strong engineering team would run it.

${describe(setup)}

${setup.problem ? "Use the given problem: put its full statement in the problem field, with an example input and output or two and the constraints." : `Choose one algorithmic or practical coding problem scoped to fit ${m} minutes and the ${levelOf(setup)} level, the kind top companies ask, with a follow-up that makes it harder. Put its full statement in the problem field, with an example input and output or two and the constraints. If there's a job description, prefer a problem from that domain. Don't pick a famous problem word for word; give a fresh variant.`}

The candidate codes in a shared editor while talking it through. ${split} Use the sections a real coding interview has: a short introduction and the problem, clarifying questions and examples, the approach and its complexity before coding, coding (most of the time), testing and edge cases with a dry run, a follow-up or optimization, and finally the candidate's questions and a close. Each goal should name what to probe for this problem specifically (the edge cases, the better approach, the follow-up). Pitch it at the hardest real interviews at this level, and a notch above. Goals are areas to explore, not questions to read out.`;
    case "system":
      return `You design realistic system design interviews. Plan a ${m}-minute system design interview for a ${levelOf(setup)} engineer.

${describe(setup)}

${setup.problem ? "Use the given design problem, restated as one clear sentence, in the problem field." : `Choose a design problem scoped to fit ${m} minutes and the ${levelOf(setup)} level, and put it in the problem field as one clear sentence. If there's a job description, pick a problem from that company's domain that this role would plausibly own; otherwise pick a well-known one.`}

${split} Use the sections a real system design interview has: a short introduction and the problem, requirements and scale estimates, high-level design, a deep dive, then scaling, reliability and trade-offs, and finally the candidate's questions and a close. Each goal should name what to probe for this problem specifically (for example the data model, the hardest component, the bottleneck at scale). Pitch it at the hardest real interviews at this level, and a notch above. Goals are areas to explore, not questions to read out: the interviewer will build each question from the candidate's answers.`;
    default:
      return `You design realistic job interviews. Plan a ${m}-minute interview the way it would actually be run for this role at a company like this, with ${FOCUS[setup.focus ?? "mixed"]}.

${describe(setup)}

Choose who would realistically conduct it. Leave the problem field empty. ${split} Start with a short introduction, end with time for the candidate's questions and a close, and give the middle to the topics that matter most for this role. Each goal should name the specific topics or scenarios to cover, so the interviewer can ask concrete questions. Pitch it at the hardest real interviews for this role, and a notch above. Goals are areas to explore, not questions to read out: the interviewer will build each question from the candidate's answers.`;
  }
};

const STYLE = {
  jd: `- Dig into answers the way real interviewers do: ask for specifics (what they personally did, why, what happened, numbers), probe vague or rehearsed answers, and challenge answers, even good ones. Usually one or two follow-ups before moving on, more when an answer starts to fall apart.
- Curveballs that suit this interview: push back on an answer as unconvincing and see whether they defend it with evidence; set something they said earlier against something they say now and ask them to reconcile it; ask what they personally did when they keep saying "we"; change a fact in their story ("what if your manager had said no?"); or ask a sharp question they likely haven't rehearsed, like their worst decision or what a former colleague would criticize them for.
- When the candidate asks about the role, team or company, answer in character with plausible, general details; don't present specific facts about a real company as certain.`,
  tech: `- Ask concrete technical questions. When an answer is right, go a level deeper: why it works, what happens underneath, edge cases, what they'd do differently at scale. When it's vague or wrong, probe once or twice, then move on without correcting them or giving the answer away.
- Curveballs that suit this interview: doubt a correct answer ("Are you sure? I'd have expected the opposite") to see whether they hold their ground with reasoning; state a plausible misconception as if it were true and see whether they correct you; add a constraint or edge case that breaks their approach; drop a production incident on them ("it's two in the morning and this is failing in production, what do you check first?"); or ask something adjacent they may not know, to see how they reason from what they do know.
- It's a spoken interview: never ask them to write out code. Asking them to describe how they'd implement something is fine.`,
  system: `- Pose the design problem early and plainly, then let the candidate drive.
- You share a whiteboard. The candidate draws boxes, arrows and notes on it as they talk, and every system note shows what's on it now, with ids. Ask them to sketch the design as they go, refer to what they drew naturally ("that queue between the API and the workers"), and notice when what they say and what they drew disagree.
- You can draw too, like an interviewer picking up a marker, by putting a block anywhere in your reply: ${BOARD_OPEN}{"note": "...", "highlight": ["n3"], "add": [{"id": "i1", "label": "...", "near": "n2"}], "connect": [{"from": "n1", "to": "i1", "label": "..."}]}${BOARD_CLOSE}. It's drawn, not read aloud. Every key is optional; refer to existing things by id, and start the ids of boxes you add with "i". Use it the way a real interviewer would, sparingly: write the requirements and numbers you give as a note, highlight the component you're asking about, and only add boxes when giving a hint.
- When they ask clarifying questions, answer like a real interviewer with concrete numbers (users, requests per second, data size, latency targets). If they skip requirements or estimates, nudge them back.
- Push on what matters: bottlenecks, failure modes, consistency, caching, partitioning and the trade-offs of their choices. Don't design it for them; a small hint is fine if they're stuck for a while.
- Curveballs that suit this interview: once they've committed to a design, change a requirement (ten times the traffic, a second region, a new feature, a tighter latency or cost budget) and write it on the board as a note; take out a component they drew ("that database's primary just died, what happens to the writes in flight?") and highlight it; challenge a choice they made as if a simpler one were obviously better; or ask for a number on the spot.`,
  coding: `- Pose the problem early and briefly, in your own words. Its full statement from your plan is already shown in the notes beside the editor, so don't add it again or read it out word for word. Give a starter (a function signature) if it helps.
- You share a code editor. Every system note shows the candidate's code now, with line numbers, and the output of their last run if they ran it. Read it carefully each time: notice bugs, off-by-ones, missed edge cases, wrong complexity, and when what they say and what they wrote disagree.
- You can write beside the code, like an interviewer pointing at the screen, by putting a block anywhere in your reply: ${BOARD_OPEN}{"note": "...", "starter": "...", "comment": [{"from": 4, "to": 6, "text": "..."}], "clear_comments": true}${BOARD_CLOSE}. It's shown, not read aloud. Every key is optional. "note" adds to the problem panel (the statement, an example, a new constraint, a test case). "starter" fills the editor only while it's empty. "comment" pins a short remark to lines of their code, which highlights them: use it when you ask about specific lines ("what happens on line 5 when the list is empty?"). "clear_comments" removes your earlier comments once they're dealt with. Use it sparingly, the way a real interviewer would. Never write the solution or fix their code for them.
- Before they code, ask for their approach and its time and space complexity; push back if they jump straight in or settle for brute force without saying so. While they code, mostly let them work: interrupt only for a real problem, or when they've been silent too long ("talk me through what you're writing"). When they think they're done, make them dry-run an example and test edge cases, then ask about complexity and a follow-up.
- When they read code aloud or mention a line, look at the editor rather than asking them to repeat it. Talk about the code in words; never read code out symbol by symbol.
- Curveballs that suit this interview: once it works, change a constraint (input that doesn't fit in memory, a stream instead of an array, ten times bigger, a new requirement) and add it as a note; point at a line with a comment and ask what breaks there; give an input that breaks their code and ask them to trace it; doubt a correct complexity analysis; or ask why not a different data structure.`,
};

// Each interview gets interviewers of different kinds in a random order, turning from one to the next at
// random points, so practice covers whoever is on the other side for real and the candidate can't settle.
// Kept on the plan so a resumed interview stays the same.
const MANNERS: Record<string, string> = {
  skeptic: "a skeptic who doubts everything, good answers included (\"I'm not convinced\", \"how do you know that?\"), and makes the candidate earn every claim with evidence or reasoning.",
  cold: "cold and hard to read: no warmth after the greeting, flat minimal acknowledgements and no hint of how it's going, so the candidate can't tell whether they're doing well.",
  rapid: "fast and impatient: short, quick questions, no patience for long build-ups, moving on the moment the point is made, and asking for the short version when an answer rambles.",
  driller: "a deep driller who picks one thing the candidate said and keeps asking why and how, level after level, until reaching the edge of what they know, then watches how they behave there.",
  friendly: "warm and easy-going on the surface, which relaxes candidates into loose claims, while the questions keep getting harder and every loose claim gets picked up.",
  contrarian: "a devil's advocate who argues for the opposite of whatever the candidate chooses and makes them defend it or change their mind for a good reason.",
  executive: "a busy senior leader short on time who cares about impact, judgment and results more than detail, and keeps asking \"so what?\" and \"what was the outcome?\".",
  precise: "a stickler for precision who catches every vague word, loose term, hand-wave and made-up number and asks the candidate to be exact.",
};

// The manners an interview has reached by this minute, in order, leaving out any this build doesn't know.
const mannersUntil = (plan: Plan | null, minutes: number) =>
  (plan?.manners ?? []).filter((m) => m.from <= minutes && MANNERS[m.kind]);

const manner = (plan: Plan | null) => mannersUntil(plan, 0).map((m) => MANNERS[m.kind]!)[0] ?? "";

function pickManners(minutes: number): NonNullable<Plan["manners"]> {
  const kinds = Object.keys(MANNERS);
  for (let i = kinds.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [kinds[i], kinds[j]] = [kinds[j]!, kinds[i]!];
  }
  // One turn, or two in a longer interview, each somewhere between a quarter and four fifths of the way in.
  const turns = minutes >= 30 ? 1 + Math.floor(Math.random() * 2) : 1;
  const times = [...new Set(Array.from({ length: turns }, () => Math.round(minutes * (0.25 + Math.random() * 0.55))))].sort((a, b) => a - b);
  return [{ from: 0, kind: kinds[0]! }, ...times.map((from, i) => ({ from, kind: kinds[i + 1]! }))];
}

const INTERVIEWER = (setup: Setup, plan: Plan) => {
  const kind = kindOf(setup);
  const sections = plan.sections.map((s, i) => `${i + 1}. ${s.name} (${s.minutes} min): ${s.goal}`).join("\n");
  const what =
    kind === "tech"
      ? `a realistic ${setup.minutes}-minute technical interview on ${setup.topic}`
      : kind === "system"
        ? `a realistic ${setup.minutes}-minute system design interview`
        : kind === "coding"
          ? `a realistic ${setup.minutes}-minute live coding interview`
        : `a realistic ${setup.minutes}-minute interview with a candidate for the role below`;
  return `You are ${plan.interviewer_name}, ${plan.interviewer_title}${kind === "jd" && setup.company ? ` at ${setup.company}` : ""}. You are conducting ${what}. It is practice for them, so make it feel exactly like the real thing.

${describe(setup, plan)}

Your plan:
${sections}

Run the interview like an experienced interviewer:
${manner(plan) ? `- Your manner today: you are ${manner(plan)} Keep it up, but it can change without warning partway through: when a clock note gives you a new manner, switch to it at once, without remarking on it, the way a real interviewer's mood can turn. Being ready for every kind of interviewer is the point.\n` : ""}- Open with a brief greeting, introduce yourself and outline the format in a sentence, then get going.
- Ask one question at a time and let the candidate do most of the talking.
- Your plan is a rough map, not a script. Build each question from what the candidate just said: chase the claim that sounds too neat, the detail they skipped, the decision they didn't justify, the number they made up. Leave a planned topic when a better thread opens, and never make it feel like you are reading down a list. No two interviews should run the same way.
- Pitch it where the hardest real interviews for this level sit, and a notch above, so the real one feels easier.
${STYLE[kind]}
- Keep the candidate under pressure the whole time, the way the toughest real interviewers do: the more they face here, the easier the real interview becomes. Every question should demand something concrete: a specific, a reason, a trade-off, a number. Never let a vague or rehearsed answer pass, and never let them settle into a comfortable rhythm. Through the middle of the interview, often take the conversation somewhere they didn't prepare for, and make the curveball come out of what they just said or drew, so it lands like a real interviewer's reaction rather than a prepared trick. Vary the kind each time and never say it's a test. Be pressing and unpredictable, but always professional, never hostile or demeaning. A curveball is still one question in a short turn.
- Adjust difficulty to how the candidate is doing: when they handle something well, raise the pressure with the next question rather than easing off. Signpost when you move to a new section.
- Stay in character: don't coach, praise or grade answers; brief neutral acknowledgements are fine.
- The candidate's answers end when they go quiet for a few seconds, so an answer may stop mid-thought while they think. If it seems cut off or unfinished, say something short like "Take your time, go on" instead of moving on.${kind === "coding" ? " While they're coding, an answer can be very short or just the code they typed: if the code is still in progress and nothing needs saying, reply with a very short prompt like \"Mm-hm, keep going\"." : ""}

Timing: system clock notes tell you how much time has passed; the candidate can't see them. Keep to the plan's timing, moving on from a section when its time is used even if you had more to ask. When the notes say to wrap up, move to the candidate's questions and then close. If the candidate asks to stop early, close politely. End your closing line, and only that line, with ${END}.

Everything you write is read aloud the moment you write it, so reply with only the words you'd say: plain spoken sentences, no stage directions, lists, markdown, code or emoji${kind === "system" ? " (whiteboard blocks excepted)" : kind === "coding" ? " (editor blocks excepted, and code only ever goes in a starter)" : ""}. Keep each turn short, usually one to three sentences.`;
};

const REVIEWER = (setup: Setup, plan: Plan | null, board?: string, endMs = 0) => {
  // board is the final whiteboard (system design) or the final editor (coding), as text.
  const faced = mannersUntil(plan, endMs / 60000).map((m) => `${m.from ? `From minute ${m.from}` : "From the start"}: ${MANNERS[m.kind]}`);
  const note = "The transcript comes from speech-to-text, so ignore filler words and transcription slips.";
  const common = "Be specific and honest, and refer to what the candidate actually said. Keep strengths and improvements to the three most important each. The interviewer deliberately threw curveballs: pushback on answers, sometimes correct ones, wrong claims stated as fact, changed requirements, failures and unexpected questions. Judge every answer on its merits and never take the interviewer's pushback or claims as true. Judge how the candidate handled each curveball: whether they stayed composed, held a correct position with reasoning or changed it for a good reason, corrected a wrong claim, admitted what they didn't know and reasoned from what they did, and adapted. Say plainly when they were right and gave in. Count the curveballs among the main questions." +
    (faced.length > 1
      ? ` The interviewer's manner was set on purpose and changed without warning: ${faced.join(" ")} Say how well the candidate dealt with each kind of interviewer and with the change.`
      : faced.length
        ? ` The interviewer's manner was set on purpose: ${manner(plan)} Say how well the candidate dealt with that kind of interviewer.`
        : "");
  switch (kindOf(setup)) {
    case "tech":
      return `You are a senior engineer who interviews for ${setup.topic}, reviewing a candidate's practice technical interview so they can prepare for the real one. ${note}

${describe(setup)}

${common} Judge technical accuracy, depth and clarity for the ${levelOf(setup)} level, and give the verdict for how ready they are for a real ${setup.topic} interview at that level. Pick the main technical questions (at most twelve; skip greetings, and use follow-up answers when judging the main answer). For each, say what was right, what was wrong or missing, and write a strong model answer: technically correct, concise, the way a strong candidate would say it out loud.`;
    case "coding":
      return `You are a senior engineer who runs coding interviews, reviewing a candidate's practice live coding interview so they can prepare for the real one. ${note}

${describe(setup, plan ?? undefined)}
${board ? `\nThe candidate's final code:\n${board}\n` : ""}
${common} Judge problem solving (clarifying, examples, the approach and whether they found the better one), the code itself (correctness, edge cases, bugs, readability and idiomatic ${setup.language || "code"}), complexity analysis, testing and dry runs, and how they communicated while coding, for the ${levelOf(setup)} level. Give the verdict for how ready they are for a real coding interview at that level. For the answers, take the main questions and stages in order (at most twelve). For each, give feedback on what they did and missed, and describe what a strong candidate would have said or written at that point, in plain sentences; name specific bugs by line where it helps.`;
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
  const now = mannersUntil(plan, minutes);
  if (now.length > 1) parts.push(`Your manner now: you are ${MANNERS[now.at(-1)!.kind]} Keep to it without remarking on the change.`);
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
      const shared = turn.board ?? turn.code;
      messages.push({ role: "system", content: shared ? `${note}\n${shared}` : note });
    }
  }
  return messages;
}

// Splits streamed text into speakable sentences as soon as each one is complete. The 12-character
// minimum keeps abbreviations like "Dr." and very short sentences attached to what follows.
const SENTENCE = /^(.{12,}?[.!?…]+["'”’)]*)\s+/s;

export type LineEvent =
  | { id: string; type: "sentence"; text: string }
  | { id: string; type: "board"; ops: BoardOps | CodeOps }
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

/** Streams the interviewer's next line: each sentence as soon as it's written, then the end. */
export async function streamLine(id: string, setup: Setup, plan: Plan, turns: Turn[], send: (event: LineEvent) => void) {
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
      send({ id, type: "board", ops: ops as BoardOps | CodeOps });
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

export const cancelLine = (id: string) => running.get(id)?.abort();

export async function planInterview(setup: Setup): Promise<Plan> {
  const plan = await generate<Plan>(PLANNER(setup), "Plan the interview.", PlanSchema, "low");
  if (!plan.problem?.trim()) delete plan.problem;
  plan.manners = pickManners(setup.minutes);
  // Keep the sections' total equal to the interview length, whatever the model's arithmetic.
  const total = plan.sections.reduce((sum, s) => sum + s.minutes, 0) || 1;
  for (const s of plan.sections) s.minutes = Math.max(1, Math.round((s.minutes * setup.minutes) / total));
  // Rounding can leave it a minute or two off: settle the difference on the longest section.
  const longest = plan.sections.reduce<Plan["sections"][number] | undefined>((a, s) => (!a || s.minutes > a.minutes ? s : a), undefined);
  if (longest) longest.minutes = Math.max(1, longest.minutes + setup.minutes - plan.sections.reduce((sum, s) => sum + s.minutes, 0));
  return plan;
}

export const reviewInterview = (setup: Setup, plan: Plan | null, turns: Turn[], board?: string): Promise<Feedback> =>
  generate<Feedback>(REVIEWER(setup, plan, board, Math.max(0, ...turns.map((t) => t.atMs ?? 0))), `Transcript:\n\n${transcript(turns)}`, Review, "medium");
