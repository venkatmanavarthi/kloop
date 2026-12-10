// The small Markdown that lab instructions and hints use, rendered as DOM nodes (never innerHTML),
// because lab text comes from a downloaded bundle and is treated as untrusted.
// Headings, paragraphs, lists, fenced or indented code, `code`, **bold** and *emphasis*.

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, ...children: (Node | string)[]) => {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
};

export function inline(text: string): (Node | string)[] {
  const out: (Node | string)[] = [];
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*/g;
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > at) out.push(text.slice(at, match.index));
    if (match[1] !== undefined) out.push(el("code", match[1]));
    else if (match[2] !== undefined) out.push(el("strong", match[2]));
    else out.push(el("em", match[3]!));
    at = match.index + match[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

export function markdown(source: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = line.match(/^```/);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith("```")) code.push(lines[i++]!);
      i++;
      fragment.append(el("pre", el("code", code.join("\n"))));
      continue;
    }
    if (/^( {4}|\t)/.test(line)) {
      const code: string[] = [];
      while (i < lines.length && (/^( {4}|\t)/.test(lines[i]!) || (!lines[i]!.trim() && /^( {4}|\t)/.test(lines[i + 1] ?? "")))) code.push(lines[i++]!.replace(/^( {4}|\t)/, ""));
      fragment.append(el("pre", el("code", code.join("\n"))));
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.*)/);
    if (heading) {
      // The step title is shown above the instructions, so a document's # heading is dropped.
      if (heading[1]!.length > 1) fragment.append(el(heading[1]!.length === 2 ? "h3" : "h4", ...inline(heading[2]!)));
      i++;
      continue;
    }
    const bullet = /^\s*[-*]\s+/;
    const number = /^\s*\d+[.)]\s+/;
    if (bullet.test(line) || number.test(line)) {
      const kind = bullet.test(line) ? bullet : number;
      const list = el(kind === bullet ? "ul" : "ol");
      while (i < lines.length && kind.test(lines[i]!)) {
        let item = lines[i++]!.replace(kind, "");
        // Continuation lines, indented under the item.
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]!) && !kind.test(lines[i]!)) item += " " + lines[i++]!.trim();
        list.append(el("li", ...inline(item)));
      }
      fragment.append(list);
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,3}\s|```|\s*[-*]\s|\s*\d+[.)]\s|( {4}|\t))/.test(lines[i]!)) paragraph.push(lines[i++]!.trim());
    if (!paragraph.length) paragraph.push(lines[i++]!.trim());
    fragment.append(el("p", ...inline(paragraph.join(" "))));
  }
  return fragment;
}
