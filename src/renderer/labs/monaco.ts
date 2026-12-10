// Monaco, trimmed to what a lab needs: the core editor, the everyday editing features and the
// languages labs use. editor.main would also pull in the TypeScript, CSS, HTML and JSON language
// services and their workers, which are most of Monaco's size and need workers of their own.
// They're also the linters, and labs deliberately have none: the learner finds the problem.
import * as monaco from "monaco-editor/editor/editor.api.js";

import "../../../node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css";
import "../../../node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon-modifiers.css";
import "monaco-editor/editor/browser/coreCommands.js";
import "monaco-editor/editor/browser/widget/codeEditor/codeEditorWidget.js";
import "monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js";
import "monaco-editor/editor/contrib/caretOperations/browser/caretOperations.js";
import "monaco-editor/editor/contrib/clipboard/browser/clipboard.js";
import "monaco-editor/editor/contrib/comment/browser/comment.js";
import "monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js";
import "monaco-editor/editor/contrib/cursorUndo/browser/cursorUndo.js";
import "monaco-editor/editor/contrib/find/browser/findController.js";
import "monaco-editor/features/find/register.js";
import "monaco-editor/editor/contrib/folding/browser/folding.js";
import "monaco-editor/editor/contrib/hover/browser/hoverContribution.js";
import "monaco-editor/editor/contrib/indentation/browser/indentation.js";
import "monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js";
import "monaco-editor/editor/contrib/multicursor/browser/multicursor.js";
import "monaco-editor/editor/contrib/smartSelect/browser/smartSelect.js";
import "monaco-editor/editor/contrib/suggest/browser/suggestController.js";
import "monaco-editor/editor/contrib/wordHighlighter/browser/wordHighlighter.js";
import "monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js";
import "monaco-editor/editor/standalone/browser/quickAccess/standaloneCommandsQuickAccess.js";
import "monaco-editor/editor/standalone/browser/quickAccess/standaloneGotoLineQuickAccess.js";

import "monaco-editor/languages/definitions/dockerfile/register.js";
import "monaco-editor/languages/definitions/go/register.js";
import "monaco-editor/languages/definitions/ini/register.js";
import "monaco-editor/languages/definitions/javascript/register.js";
import "monaco-editor/languages/definitions/markdown/register.js";
import "monaco-editor/languages/definitions/python/register.js";
import "monaco-editor/languages/definitions/shell/register.js";
import "monaco-editor/languages/definitions/typescript/register.js";
import "monaco-editor/languages/definitions/yaml/register.js";

// The editor worker (diffing, word suggestions) is built separately by scripts/build.ts and inlined
// as text: a page loaded from file:// can't start a worker from a file, but it can from a blob.
declare const __EDITOR_WORKER__: string;
const workerUrl = URL.createObjectURL(new Blob([__EDITOR_WORKER__], { type: "text/javascript" }));
(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker: () => new Worker(workerUrl, { type: "module", name: "editor" }),
};

// A neutral dark editor with familiar Dark+ syntax colors: code reads best on a plain background.
// The rest of the Labs page uses the same background (labs.css).
monaco.editor.defineTheme("labs", {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "comment", foreground: "6a9955", fontStyle: "italic" },
    { token: "keyword", foreground: "569cd6" },
    { token: "string", foreground: "ce9178" },
    { token: "number", foreground: "b5cea8" },
    { token: "type", foreground: "4ec9b0" },
    { token: "variable", foreground: "9cdcfe" },
    { token: "tag", foreground: "569cd6" },
    { token: "attribute.name", foreground: "9cdcfe" },
  ],
  colors: {
    "editor.background": "#1e1e1e",
    "editor.foreground": "#d4d4d4",
    "editorLineNumber.foreground": "#6e7681",
    "editorLineNumber.activeForeground": "#c6c6c6",
    "editor.lineHighlightBackground": "#2a2d2e",
    "editor.selectionBackground": "#264f78",
    "editorCursor.foreground": "#aeafad",
    "editorWidget.background": "#252526",
    "editorWidget.border": "#454545",
  },
});

const BY_NAME: Record<string, string> = { Dockerfile: "dockerfile", Makefile: "shell", "go.mod": "go" };
const BY_EXT: Record<string, string> = {
  py: "python", go: "go", sh: "shell", bash: "shell", yaml: "yaml", yml: "yaml", md: "markdown",
  js: "javascript", mjs: "javascript", json: "javascript", ts: "typescript", ini: "ini", toml: "ini",
  cfg: "ini", conf: "ini", env: "ini", txt: "plaintext",
};

export function languageFor(path: string): string {
  const name = path.split("/").pop() ?? path;
  if (BY_NAME[name]) return BY_NAME[name]!;
  if (/^Dockerfile\b|\.dockerfile$/i.test(name)) return "dockerfile";
  return BY_EXT[name.split(".").pop()?.toLowerCase() ?? ""] ?? "plaintext";
}

export { monaco };
