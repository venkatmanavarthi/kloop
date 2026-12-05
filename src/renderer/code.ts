import { applyCodeOps, emptyCode, type CodeOps, type CodePad } from "../core/code";

// The coding interview's shared editor: the problem and the interviewer's notes on top, the
// candidate's code below with line numbers, and the interviewer's comments pinned to lines of it.
// JavaScript can be run in a throwaway worker; for other languages the candidate dry-runs out loud.

const LINE = 20; // px, matches .code__text line-height in styles.css
const RUN_MS = 5000;
const OUTPUT_MAX = 8000;

export const LANGUAGES = ["Python", "JavaScript", "TypeScript", "Java", "C++", "Go", "C#", "Rust", "Kotlin", "Swift", "Ruby"];
const runnable = (language: string) => language === "JavaScript";

export type CodeHandle = {
  load(pad: CodePad | undefined): void;
  get(): CodePad;
  /** Shows the interviewer's ops. */
  apply(ops: CodeOps): void;
  /** Whether the candidate is typing in the editor right now. */
  focused(): boolean;
};

type Options = {
  readOnly?: boolean;
  onChange?: (pad: CodePad) => void;
  /** Whenever the candidate types or runs code, so the answer isn't handed over mid-thought. */
  onActivity?: () => void;
};

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = "") =>
  Object.assign(document.createElement(tag), { className, textContent: text });

export function createCodePad(root: HTMLElement, options: Options = {}): CodeHandle {
  let pad = emptyCode();
  root.classList.add("code");
  root.toggleAttribute("data-readonly", !!options.readOnly);

  // ── Problem and notes ──
  const problem = make("section", "code__problem");
  const notes = make("ol", "code__notes");
  const comments = make("ul", "code__comments");
  problem.append(make("h2", "label", "Problem"), notes, comments);

  // ── Editor ──
  const editor = make("div", "code__editor");
  const head = make("div", "code__head");
  const language = make("span", "code__lang");
  const hint = make("span", "code__hint");
  const run = Object.assign(make("button", "board__tool code__run", "Run"), { type: "button", title: "Run (⌘/Ctrl + Enter)" });
  head.append(language, hint, run);
  const body = make("div", "code__body");
  const gutter = make("div", "code__gutter");
  const bands = make("div", "code__bands");
  const text = Object.assign(document.createElement("textarea"), {
    className: "code__text",
    spellcheck: false,
    wrap: "off",
    readOnly: !!options.readOnly,
    placeholder: "Write your code here, and talk it through as you go.",
  });
  text.setAttribute("autocapitalize", "off");
  text.setAttribute("autocomplete", "off");
  text.setAttribute("aria-label", "Code editor");
  body.append(gutter, bands, text);
  const output = make("pre", "code__output");
  editor.append(head, body, output);
  root.append(problem, editor);

  const changed = () => options.onChange?.(get());

  function renderNotes() {
    notes.replaceChildren(...pad.notes.map((note) => make("li", "", note)));
    comments.replaceChildren(
      ...pad.comments.map((c) => {
        const item = make("li", "");
        item.append(make("b", "", c.from === c.to ? `Line ${c.from}` : `Lines ${c.from}–${c.to}`), c.text ? ` ${c.text}` : "");
        item.addEventListener("click", () => scrollToLine(c.from));
        return item;
      }),
    );
    problem.hidden = !pad.notes.length && !pad.comments.length;
  }

  function renderGutter() {
    const count = Math.max(1, text.value.split("\n").length);
    if (gutter.childElementCount !== count)
      gutter.replaceChildren(...Array.from({ length: count }, (_, i) => make("span", "", String(i + 1))));
    bands.replaceChildren(
      ...pad.comments.map((c) => {
        const band = make("div", "code__band");
        band.style.top = `${(c.from - 1) * LINE}px`;
        band.style.height = `${(c.to - c.from + 1) * LINE}px`;
        return band;
      }),
    );
    syncScroll();
  }

  function syncScroll() {
    gutter.style.transform = `translateY(${-text.scrollTop}px)`;
    bands.style.transform = `translateY(${-text.scrollTop}px)`;
  }

  function scrollToLine(line: number) {
    text.scrollTop = Math.max(0, (line - 3) * LINE);
  }

  function renderHead() {
    language.textContent = pad.language;
    run.hidden = !!options.readOnly || !runnable(pad.language);
    hint.textContent = options.readOnly ? "" : runnable(pad.language) ? "" : "Your interviewer reads your code as you write it. Dry-run it out loud.";
    output.hidden = pad.output === undefined;
    output.textContent = pad.output ?? "";
  }

  function render() {
    if (text.value !== pad.text) text.value = pad.text;
    renderNotes();
    renderGutter();
    renderHead();
  }

  // ── Typing ──
  const indentUnit = () => (["Go"].includes(pad.language) ? "\t" : pad.language === "Python" ? "    " : "  ");

  function edit(replacement: string, start: number, end: number, caret = start + replacement.length) {
    text.setRangeText(replacement, start, end, "end");
    text.setSelectionRange(caret, caret);
    commitText();
  }

  function commitText() {
    pad.text = text.value;
    renderGutter();
    options.onActivity?.();
    changed();
  }

  text.addEventListener("input", commitText);
  text.addEventListener("scroll", syncScroll);
  text.addEventListener("keydown", (e) => {
    if (options.readOnly) return;
    options.onActivity?.();
    const { selectionStart: start, selectionEnd: end, value } = text;
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (!run.hidden) runCode();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      if (e.shiftKey) {
        const line = value.slice(lineStart);
        const strip = line.match(/^(\t| {1,4})/)?.[0].length ?? 0;
        if (strip) edit("", lineStart, lineStart + strip, Math.max(lineStart, start - strip));
      } else edit(indentUnit(), start, end);
      return;
    }
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      // Keep the line's indentation, and indent one more after an opening brace or a colon.
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const before = value.slice(lineStart, start);
      const indent = before.match(/^[ \t]*/)![0];
      const opens = /[{[(:]\s*$/.test(before);
      edit(`\n${indent}${opens ? indentUnit() : ""}`, start, end);
    }
  });

  // ── Running JavaScript ──
  // The candidate's code runs in a worker from a blob: no DOM, no Node, no app access, and it's
  // terminated after a few seconds so an infinite loop can't hang anything.
  let worker: Worker | null = null;
  function runCode() {
    worker?.terminate();
    options.onActivity?.();
    let out = "";
    const finish = (extra = "") => {
      worker?.terminate();
      worker = null;
      clearTimeout(timer);
      pad.output = (out + extra).slice(0, OUTPUT_MAX).replace(/\n$/, "");
      run.textContent = "Run";
      renderHead();
      changed();
    };
    const prelude = `const __send = (kind, args) => postMessage({ kind, text: args.map((a) => { try { return typeof a === "string" ? a : JSON.stringify(a, (k, v) => typeof v === "bigint" ? v + "n" : v) ?? String(a); } catch { return String(a); } }).join(" ") });
for (const name of ["log", "info", "warn", "error", "debug"]) console[name] = (...args) => __send(name, args);
self.addEventListener("error", (e) => { postMessage({ kind: "error", text: String(e.message) }); postMessage({ kind: "done" }); e.preventDefault(); });
self.addEventListener("unhandledrejection", (e) => { postMessage({ kind: "error", text: "Unhandled rejection: " + String(e.reason) }); });
`;
    const url = URL.createObjectURL(new Blob([`${prelude}\n${pad.text}\n;postMessage({ kind: "done" });`], { type: "text/javascript" }));
    worker = new Worker(url);
    URL.revokeObjectURL(url);
    run.textContent = "Running…";
    const timer = window.setTimeout(() => finish(`\n[Stopped after ${RUN_MS / 1000} seconds]`), RUN_MS);
    worker.onmessage = (e: MessageEvent<{ kind: string; text?: string }>) => {
      if (e.data.kind === "done") return finish();
      out += `${e.data.kind === "error" ? "Error: " : ""}${e.data.text}\n`;
      if (out.length > OUTPUT_MAX) finish("\n[Output truncated]");
    };
    worker.onerror = (e) => {
      e.preventDefault();
      finish(`Error: ${e.message}`);
    };
  }
  run.addEventListener("click", runCode);

  function get(): CodePad {
    return structuredClone(pad);
  }

  function load(next: CodePad | undefined) {
    worker?.terminate();
    worker = null;
    pad = next ? structuredClone(next) : emptyCode();
    text.value = pad.text;
    text.scrollTop = 0;
    render();
  }

  function apply(ops: CodeOps) {
    const before = pad.text;
    pad = applyCodeOps(pad, ops);
    render();
    if (pad.text !== before) text.setSelectionRange(pad.text.length, pad.text.length);
    const latest = pad.comments.at(-1);
    if (ops.comment?.length && latest) scrollToLine(latest.from);
    changed();
  }

  render();
  return { load, get, apply, focused: () => document.activeElement === text };
}
