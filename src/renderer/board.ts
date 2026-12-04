import type { Author, Board, BoardEdge, BoardNode, BoardOps } from "../main/board";

// The system design whiteboard: an SVG the candidate draws boxes, arrows and notes on, which the
// interviewer can draw on too (apply). Drag empty space to pan.
//
// Tools: Select (V) · Box (B) · Arrow (A) · Note (N). Double-click to write in a box or on an arrow,
// or on empty space to add a box. Delete or Backspace removes what's selected.

const SVG = "http://www.w3.org/2000/svg";
const LINE = 18;
const PAD = 12;
const SIZE = { box: { width: 150, chars: 18 }, note: { width: 196, chars: 26 } };

type Tool = "select" | "box" | "arrow" | "note";
type Selection = { type: "node" | "edge"; id: string } | null;
type Drag =
  | { mode: "move"; id: string; dx: number; dy: number; moved: boolean }
  | { mode: "pan"; x: number; y: number; viewX: number; viewY: number }
  | { mode: "arrow"; from: string; x: number; y: number }
  | null;

export type BoardHandle = {
  load(board: Board | undefined): void;
  get(): Board;
  /** Draws the interviewer's ops. */
  apply(ops: BoardOps): void;
  /** Lays the board out again after its container changes size or becomes visible. */
  fit(): void;
};

type Options = {
  readOnly?: boolean;
  /** After every change the candidate or interviewer makes. */
  onChange?: (board: Board) => void;
  /** Whenever the candidate is drawing or writing, even before a change is committed. */
  onActivity?: () => void;
};

const el = <K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number> = {}) => {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
};

// Word-wraps a label into lines of at most `chars` characters.
function wrap(text: string, chars: number): string[] {
  const lines: string[] = [];
  for (const paragraph of (text || "").split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (line && (line + " " + word).length > chars) {
        lines.push(line);
        line = "";
      }
      line = line ? `${line} ${word}` : word;
      while (line.length > chars) {
        lines.push(line.slice(0, chars));
        line = line.slice(chars);
      }
    }
    lines.push(line);
  }
  return lines.length ? lines : [""];
}

const sizeOf = (node: BoardNode) => {
  const { width, chars } = SIZE[node.kind];
  const lines = wrap(node.label, chars);
  return { w: width, h: Math.max(52, PAD * 2 + lines.length * LINE), lines };
};

// Where the line from a box's centre towards (tx, ty) leaves the box.
function edgePoint(node: BoardNode, tx: number, ty: number) {
  const { w, h } = sizeOf(node);
  const cx = node.x + w / 2;
  const cy = node.y + h / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  if (!dx && !dy) return { x: cx, y: cy };
  const t = Math.min(w / 2 / Math.abs(dx || 1e-9), h / 2 / Math.abs(dy || 1e-9));
  return { x: cx + dx * Math.min(t, 1), y: cy + dy * Math.min(t, 1) };
}

const centre = (node: BoardNode) => {
  const { w, h } = sizeOf(node);
  return { x: node.x + w / 2, y: node.y + h / 2 };
};

export function createBoard(root: HTMLElement, options: Options = {}): BoardHandle {
  let board: Board = { nodes: [], edges: [] };
  let tool: Tool = "select";
  let selected: Selection = null;
  let drag: Drag = null;
  let pulsing = new Set<string>();
  let pulseTimer = 0;
  const view = { x: 0, y: 0, w: 800, h: 600 };

  root.replaceChildren();
  root.classList.add("board");
  root.toggleAttribute("data-readonly", !!options.readOnly);

  const svg = el("svg", { class: "board__svg" });
  const defs = el("defs");
  const marker = el("marker", { id: `arrow-${Math.random().toString(36).slice(2)}`, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" });
  marker.append(el("path", { d: "M0,0 L10,5 L0,10 z", class: "board__head" }));
  const grid = el("pattern", { id: `grid-${Math.random().toString(36).slice(2)}`, width: 24, height: 24, patternUnits: "userSpaceOnUse" });
  grid.append(el("circle", { cx: 1, cy: 1, r: 1, class: "board__dot" }));
  defs.append(marker, grid);
  const background = el("rect", { class: "board__bg", fill: `url(#${grid.id})` });
  const layer = el("g");
  const ghost = el("line", { class: "board__ghost", "marker-end": `url(#${marker.id})` });
  ghost.setAttribute("visibility", "hidden");
  svg.append(defs, background, layer, ghost);
  root.append(svg);

  // ── Toolbar ──
  const tools: [Tool, string, string][] = [
    ["select", "Select", "V"],
    ["box", "Box", "B"],
    ["arrow", "Arrow", "A"],
    ["note", "Note", "N"],
  ];
  const toolbar = document.createElement("div");
  toolbar.className = "board__tools";
  const toolButtons = new Map<Tool, HTMLButtonElement>();
  for (const [name, label, key] of tools) {
    const button = Object.assign(document.createElement("button"), { type: "button", className: "board__tool", title: `${label} (${key})` });
    button.append(label, Object.assign(document.createElement("kbd"), { textContent: key }));
    button.addEventListener("click", () => setTool(name));
    toolButtons.set(name, button);
    toolbar.append(button);
  }
  const remove = Object.assign(document.createElement("button"), { type: "button", className: "board__tool board__tool--delete", textContent: "Delete", title: "Delete selected (⌫)" });
  remove.addEventListener("click", () => deleteSelected());
  toolbar.append(remove);
  const hint = Object.assign(document.createElement("p"), { className: "board__hint" });
  if (!options.readOnly) root.append(toolbar, hint);

  // ── Label editor ──
  const editor = Object.assign(document.createElement("textarea"), { className: "board__editor", rows: 1, spellcheck: false });
  editor.hidden = true;
  root.append(editor);
  let editing: { type: "node" | "edge"; id: string; fresh: boolean } | null = null;

  function setTool(next: Tool) {
    tool = next;
    for (const [name, button] of toolButtons) button.toggleAttribute("data-active", name === next);
    root.dataset.tool = next;
    hint.textContent = {
      select: "Drag boxes to move them, drag empty space to pan. Double-click to write.",
      box: "Click to place a box.",
      arrow: "Drag from one box to another.",
      note: "Click to place a note.",
    }[next];
  }

  // ── Coordinates ──

  function fit() {
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (options.readOnly) {
      // Frame the whole drawing.
      const sizes = board.nodes.map((n) => ({ n, ...sizeOf(n) }));
      const minX = Math.min(...sizes.map((s) => s.n.x)) - 30;
      const minY = Math.min(...sizes.map((s) => s.n.y)) - 30;
      const maxX = Math.max(...sizes.map((s) => s.n.x + s.w)) + 30;
      const maxY = Math.max(...sizes.map((s) => s.n.y + s.h)) + 30;
      Object.assign(view, sizes.length ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY } : { x: 0, y: 0, w: rect.width, h: rect.height });
      svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    } else {
      view.w = rect.width;
      view.h = rect.height;
    }
    svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
    // A background far larger than the view, so panning never shows its edge.
    Object.entries({ x: view.x - 5000, y: view.y - 5000, width: view.w + 10000, height: view.h + 10000 }).forEach(([k, v]) => background.setAttribute(k, String(v)));
  }
  new ResizeObserver(() => fit()).observe(svg);

  const point = (e: { clientX: number; clientY: number }) => {
    const rect = svg.getBoundingClientRect();
    return { x: view.x + ((e.clientX - rect.left) / rect.width) * view.w, y: view.y + ((e.clientY - rect.top) / rect.height) * view.h };
  };

  // ── Model ──

  const nodeById = (id: string) => board.nodes.find((n) => n.id === id);
  const edgeById = (id: string) => board.edges.find((e) => e.id === id);
  // The interviewer may refer to things by id or by their label.
  const resolve = (ref: string) => nodeById(ref) ?? board.nodes.find((n) => n.label.trim().toLowerCase() === ref.trim().toLowerCase());

  function nextId(prefix: string) {
    const used = new Set([...board.nodes.map((n) => n.id), ...board.edges.map((e) => e.id)]);
    let i = 1;
    while (used.has(`${prefix}${i}`)) i++;
    return `${prefix}${i}`;
  }

  function changed() {
    render();
    options.onChange?.(get());
  }

  function addNode(kind: BoardNode["kind"], x: number, y: number, label: string, by: Author, id?: string): BoardNode {
    // Notes get their own ids, so they never take an id the interviewer means for one of its boxes.
    const prefix = kind === "note" ? "note" : by === "interviewer" ? "i" : "n";
    const node: BoardNode = { id: id && !nodeById(id) && !edgeById(id) ? id : nextId(prefix), kind, x: Math.round(x), y: Math.round(y), label, by };
    board.nodes.push(node);
    return node;
  }

  function addEdge(from: string, to: string, label: string, by: Author): BoardEdge | null {
    if (from === to || board.edges.some((e) => e.from === from && e.to === to)) return null;
    const edge: BoardEdge = { id: nextId("e"), from, to, label, by };
    board.edges.push(edge);
    return edge;
  }

  function deleteSelected() {
    if (!selected || options.readOnly) return;
    if (selected.type === "node") {
      const id = selected.id;
      board.nodes = board.nodes.filter((n) => n.id !== id);
      board.edges = board.edges.filter((e) => e.from !== id && e.to !== id);
    } else {
      const id = selected.id;
      board.edges = board.edges.filter((e) => e.id !== id);
    }
    selected = null;
    options.onActivity?.();
    changed();
  }

  // A free spot for a new box, trying `near` first, then around the middle of the view.
  function freeSpot(kind: BoardNode["kind"], near?: BoardNode, from?: { x: number; y: number }) {
    const spot = findSpot(kind, near, from);
    // Keep what the interviewer draws on screen, where the candidate can read it.
    const { width } = SIZE[kind];
    return {
      x: Math.max(view.x + 16, Math.min(spot.x, view.x + view.w - width - 16)),
      y: Math.max(view.y + 60, Math.min(spot.y, view.y + view.h - 90)),
    };
  }

  function findSpot(kind: BoardNode["kind"], near?: BoardNode, from?: { x: number; y: number }) {
    const { width } = SIZE[kind];
    const overlaps = (x: number, y: number) => {
      const h = 80;
      return board.nodes.some((n) => {
        const s = sizeOf(n);
        return x < n.x + s.w + 24 && x + width + 24 > n.x && y < n.y + s.h + 24 && y + h + 24 > n.y;
      });
    };
    const origin = near ? { x: near.x, y: near.y } : from ?? { x: view.x + view.w / 2 - width / 2, y: view.y + view.h / 2 - 30 };
    const steps = near
      ? [[220, 0], [0, 120], [-220, 0], [0, -120], [220, 120], [-220, 120], [220, -120], [-220, -120]]
      : [[0, 0]];
    for (let ring = 1; ring <= 6; ring++)
      for (const [dx, dy] of steps) {
        const x = origin.x + dx! * ring;
        const y = origin.y + dy! * ring;
        if (!overlaps(x, y)) return { x, y };
      }
    // Spiral out from the origin when the obvious spots are taken.
    for (let r = 1; r < 40; r++)
      for (let a = 0; a < 8; a++) {
        const x = origin.x + Math.cos((a / 8) * Math.PI * 2) * r * 60;
        const y = origin.y + Math.sin((a / 8) * Math.PI * 2) * r * 40;
        if (!overlaps(x, y)) return { x, y };
      }
    return origin;
  }

  function apply(ops: BoardOps) {
    // An id the interviewer asked for may already be taken; within this drawing it still means the new box.
    const alias = new Map<string, string>();
    const find = (ref: unknown) => (typeof ref === "string" ? nodeById(alias.get(ref) ?? "") ?? resolve(ref) : undefined);
    // The ops come from a model, so every field is checked before use.
    for (const add of Array.isArray(ops.add) ? ops.add : []) {
      const label = typeof add?.label === "string" ? add.label.trim() : "";
      if (!label) continue;
      const id = typeof add.id === "string" ? add.id : undefined;
      const spot = freeSpot("box", find(add.near));
      const node = addNode("box", spot.x, spot.y, label, "interviewer", id);
      if (id) alias.set(id, node.id);
    }
    if (typeof ops.note === "string" && ops.note.trim()) {
      // Interviewer notes stack down the right of the visible board.
      const spot = freeSpot("note", undefined, { x: view.x + view.w - SIZE.note.width - 24, y: view.y + 64 });
      addNode("note", spot.x, spot.y, ops.note.trim(), "interviewer");
    }
    for (const link of Array.isArray(ops.connect) ? ops.connect : []) {
      const from = find(link?.from);
      const to = find(link?.to);
      if (from && to) addEdge(from.id, to.id, typeof link.label === "string" ? link.label.trim() : "", "interviewer");
    }
    const highlight = (Array.isArray(ops.highlight) ? ops.highlight : []).map(find).filter(Boolean) as BoardNode[];
    if (highlight.length) {
      pulsing = new Set(highlight.map((n) => n.id));
      // A newer highlight restarts the timer rather than being cut short by the older one.
      clearTimeout(pulseTimer);
      pulseTimer = window.setTimeout(() => {
        pulsing.clear();
        render();
      }, 4500);
    }
    changed();
  }

  // ── Rendering ──

  function render() {
    layer.replaceChildren();
    root.toggleAttribute("data-empty", board.nodes.length === 0);
    for (const edge of board.edges) {
      const from = nodeById(edge.from);
      const to = nodeById(edge.to);
      if (!from || !to) continue;
      const a = edgePoint(from, centre(to).x, centre(to).y);
      const b = edgePoint(to, centre(from).x, centre(from).y);
      const g = el("g", { class: `board__edge${edge.by === "interviewer" ? " by-interviewer" : ""}${selected?.type === "edge" && selected.id === edge.id ? " is-selected" : ""}`, "data-edge": edge.id });
      g.append(el("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: "board__hit" }));
      g.append(el("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: "board__line", "marker-end": `url(#${marker.id})` }));
      if (edge.label) {
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const width = Math.min(220, edge.label.length * 7 + 14);
        g.append(el("rect", { x: mx - width / 2, y: my - 11, width, height: 22, rx: 6, class: "board__tag" }));
        const text = el("text", { x: mx, y: my + 4, class: "board__tagtext", "text-anchor": "middle" });
        text.textContent = edge.label.length > 30 ? `${edge.label.slice(0, 29)}…` : edge.label;
        g.append(text);
      }
      layer.append(g);
    }
    for (const node of board.nodes) {
      const { w, h, lines } = sizeOf(node);
      const classes = [
        "board__node",
        `board__node--${node.kind}`,
        node.by === "interviewer" && "by-interviewer",
        selected?.type === "node" && selected.id === node.id && "is-selected",
        pulsing.has(node.id) && "is-pulsing",
      ].filter(Boolean);
      const g = el("g", { class: classes.join(" "), transform: `translate(${node.x} ${node.y})`, "data-node": node.id });
      g.append(el("rect", { width: w, height: h, rx: node.kind === "box" ? 10 : 4 }));
      const text = el("text", { x: node.kind === "box" ? w / 2 : PAD, y: (h - lines.length * LINE) / 2 + LINE - 5, "text-anchor": node.kind === "box" ? "middle" : "start" });
      lines.forEach((line, i) => {
        const span = el("tspan", { x: node.kind === "box" ? w / 2 : PAD, dy: i === 0 ? 0 : LINE });
        span.textContent = line;
        text.append(span);
      });
      if (!node.label) text.classList.add("is-empty");
      if (!node.label) (text.firstChild as SVGTSpanElement).textContent = node.kind === "box" ? "Double-click to name" : "Double-click to write";
      g.append(text);
      if (node.by === "interviewer") {
        const tag = el("text", { x: w - 6, y: -6, class: "board__by", "text-anchor": "end" });
        tag.textContent = "interviewer";
        g.append(tag);
      }
      layer.append(g);
    }
  }

  // ── Editing labels ──

  function edit(type: "node" | "edge", id: string, fresh = false) {
    if (options.readOnly) return;
    const svgRect = svg.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    const toScreen = (x: number, y: number) => ({
      left: svgRect.left - rootRect.left + ((x - view.x) / view.w) * svgRect.width,
      top: svgRect.top - rootRect.top + ((y - view.y) / view.h) * svgRect.height,
    });
    let box: { x: number; y: number; w: number; h: number; value: string };
    if (type === "node") {
      const node = nodeById(id)!;
      const s = sizeOf(node);
      box = { x: node.x, y: node.y, w: s.w, h: Math.max(s.h, 52), value: node.label };
    } else {
      const edge = edgeById(id)!;
      const a = centre(nodeById(edge.from)!);
      const b = centre(nodeById(edge.to)!);
      box = { x: (a.x + b.x) / 2 - 80, y: (a.y + b.y) / 2 - 18, w: 160, h: 36, value: edge.label };
    }
    const at = toScreen(box.x, box.y);
    Object.assign(editor.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${box.w}px`, minHeight: `${box.h}px` });
    editor.value = box.value;
    editor.placeholder = type === "edge" ? "Label (optional)" : "";
    editing = { type, id, fresh };
    editor.hidden = false;
    editor.focus();
    editor.select();
  }

  function commitEdit(keep = true) {
    if (!editing) return;
    const { type, id, fresh } = editing;
    editing = null;
    editor.hidden = true;
    const value = editor.value.trim();
    if (type === "node") {
      const node = nodeById(id);
      if (node && keep) node.label = value;
      // A new box abandoned without a name isn't kept.
      if (node && fresh && (!keep || !value)) board.nodes = board.nodes.filter((n) => n.id !== id);
    } else {
      const edge = edgeById(id);
      if (edge && keep) edge.label = value;
    }
    changed();
  }

  editor.addEventListener("input", () => options.onActivity?.());
  editor.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      commitEdit();
    }
    if (e.key === "Escape") commitEdit(false);
  });
  editor.addEventListener("blur", () => commitEdit());

  // ── Pointer ──

  const targetOf = (e: Event) => {
    const t = e.target as Element;
    const node = t.closest?.("[data-node]")?.getAttribute("data-node");
    const edge = t.closest?.("[data-edge]")?.getAttribute("data-edge");
    return { node: node ?? null, edge: edge ?? null };
  };

  svg.addEventListener("pointerdown", (e) => {
    if (options.readOnly || e.button !== 0) return;
    // Keep the click from moving focus, which would close the label editor it may be about to open.
    e.preventDefault();
    if (editing) commitEdit();
    const p = point(e);
    const { node, edge } = targetOf(e);
    options.onActivity?.();
    if ((tool === "box" || tool === "note") && !node) {
      const { width } = SIZE[tool];
      const created = addNode(tool, p.x - width / 2, p.y - 26, "", "candidate");
      selected = { type: "node", id: created.id };
      setTool("select");
      render();
      setTimeout(() => edit("node", created.id, true));
      return;
    }
    if (tool === "arrow") {
      if (!node) return;
      drag = { mode: "arrow", from: node, x: p.x, y: p.y };
      svg.setPointerCapture(e.pointerId);
      return;
    }
    if (node) {
      const n = nodeById(node)!;
      selected = { type: "node", id: node };
      drag = { mode: "move", id: node, dx: p.x - n.x, dy: p.y - n.y, moved: false };
    } else if (edge) {
      selected = { type: "edge", id: edge };
    } else {
      selected = null;
      drag = { mode: "pan", x: e.clientX, y: e.clientY, viewX: view.x, viewY: view.y };
    }
    svg.setPointerCapture(e.pointerId);
    render();
  });

  svg.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const p = point(e);
    if (drag.mode === "move") {
      const n = nodeById(drag.id);
      if (!n) return;
      n.x = Math.round(p.x - drag.dx);
      n.y = Math.round(p.y - drag.dy);
      drag.moved = true;
      options.onActivity?.();
      render();
    } else if (drag.mode === "pan") {
      const rect = svg.getBoundingClientRect();
      view.x = drag.viewX - ((e.clientX - drag.x) / rect.width) * view.w;
      view.y = drag.viewY - ((e.clientY - drag.y) / rect.height) * view.h;
      fit();
    } else {
      const from = nodeById(drag.from)!;
      const a = edgePoint(from, p.x, p.y);
      Object.entries({ x1: a.x, y1: a.y, x2: p.x, y2: p.y }).forEach(([k, v]) => ghost.setAttribute(k, String(v)));
      ghost.setAttribute("visibility", "visible");
      options.onActivity?.();
    }
  });

  svg.addEventListener("pointerup", (e) => {
    const current = drag;
    drag = null;
    ghost.setAttribute("visibility", "hidden");
    if (!current) return;
    if (current.mode === "move" && current.moved) changed();
    if (current.mode === "arrow") {
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest("[data-node]")?.getAttribute("data-node");
      if (over && over !== current.from) {
        const created = addEdge(current.from, over, "", "candidate");
        if (created) {
          selected = { type: "edge", id: created.id };
          setTool("select");
          changed();
          setTimeout(() => edit("edge", created.id));
        }
      }
    }
  });

  svg.addEventListener("dblclick", (e) => {
    if (options.readOnly) return;
    const { node, edge } = targetOf(e);
    if (node) return edit("node", node);
    if (edge) return edit("edge", edge);
    const p = point(e);
    const created = addNode("box", p.x - SIZE.box.width / 2, p.y - 26, "", "candidate");
    selected = { type: "node", id: created.id };
    render();
    edit("node", created.id, true);
  });

  // Shortcuts work while the board is on screen and nothing else has the keyboard.
  document.addEventListener("keydown", (e) => {
    if (options.readOnly || !root.isConnected || root.closest("[hidden]") || !root.offsetParent) return;
    if ((e.target as HTMLElement).closest("input, textarea, select") || e.metaKey || e.ctrlKey || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === "delete" || key === "backspace") {
      e.preventDefault();
      deleteSelected();
    } else if (key === "escape") {
      selected = null;
      setTool("select");
      render();
    } else {
      const picked = tools.find(([, , k]) => k.toLowerCase() === key);
      if (picked) setTool(picked[0]);
    }
  });

  function get(): Board {
    return structuredClone(board);
  }

  function load(next: Board | undefined) {
    board = next ? structuredClone(next) : { nodes: [], edges: [] };
    selected = null;
    clearTimeout(pulseTimer);
    pulsing.clear();
    view.x = 0;
    view.y = 0;
    setTool("select");
    fit();
    render();
  }

  setTool("select");
  return { load, get, apply, fit: () => (fit(), render()) };
}
