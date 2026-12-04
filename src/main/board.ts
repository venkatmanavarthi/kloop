// The shared whiteboard of a system design interview: boxes, notes and arrows, drawn by the candidate
// or the interviewer. Shared by the main process and the page, so it imports nothing at runtime.

export type Author = "candidate" | "interviewer";

export type BoardNode = {
  id: string;
  kind: "box" | "note";
  x: number;
  y: number;
  label: string;
  by: Author;
};

export type BoardEdge = { id: string; from: string; to: string; label: string; by: Author };

export type Board = { nodes: BoardNode[]; edges: BoardEdge[] };

// What the interviewer writes inside <board>…</board> to draw. Every key is optional.
export type BoardOps = {
  note?: string;
  add?: { id?: string; label: string; near?: string }[];
  connect?: { from: string; to: string; label?: string }[];
  highlight?: string[];
};

export const emptyBoard = (): Board => ({ nodes: [], edges: [] });

/** The board as text, for the interviewer to read. Ids let it refer to things when it draws. */
export function describeBoard(board: Board | undefined): string {
  if (!board || (board.nodes.length === 0 && board.edges.length === 0)) return "Whiteboard: empty.";
  const name = (id: string) => {
    const node = board.nodes.find((n) => n.id === id);
    return node ? `[${node.id}] "${node.label || "untitled"}"` : `[${id}]`;
  };
  const who = (by: Author) => (by === "interviewer" ? " (you drew this)" : "");
  const boxes = board.nodes.filter((n) => n.kind === "box");
  const notes = board.nodes.filter((n) => n.kind === "note");
  const lines = ["Whiteboard now:"];
  if (boxes.length) lines.push(`Boxes: ${boxes.map((n) => `${name(n.id)}${who(n.by)}`).join("; ")}`);
  if (board.edges.length)
    lines.push(`Arrows: ${board.edges.map((e) => `${name(e.from)} → ${name(e.to)}${e.label ? ` labelled "${e.label}"` : ""}${who(e.by)}`).join("; ")}`);
  if (notes.length) lines.push(`Notes: ${notes.map((n) => `${name(n.id)}${who(n.by)}`).join("; ")}`);
  return lines.join("\n");
}
