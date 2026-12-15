// Lobby's own Markdown, read into blocks for the Docs tab (ADR 0061). It reads only what docs/microapps/README.md and
// guide.md use: headings, paragraphs, flat lists whose items may hold more blocks, fenced code, tables, and inside a
// line `code`, **bold** and [a link](address), whose address is dropped. Anything else stays as the characters typed.
// It makes no markup: every piece is text, for the page to set with textContent.
export interface Inline { text: string; code?: true; bold?: true }
export type Block =
  | { kind: "heading"; level: 1 | 2 | 3 | 4; text: Inline[] }
  | { kind: "para"; text: Inline[] }
  | { kind: "list"; ordered: boolean; items: Block[][] }
  | { kind: "code"; label: string; text: string }
  | { kind: "table"; head: Inline[][]; rows: Inline[][][] };

const FENCE = /^```(.*)$/;
const HEADING = /^(#{1,4}) +(.+)$/;
const ITEM = /^(-|\d+\.) +(.*)$/;
const DIVIDER = /^\|(?: *:?-+:? *\|)+ *$/;

export function parseMarkdown(source: string): Block[] {
  return blocks(source.replace(/\r\n?/g, "\n").split("\n"));
}

export function plain(text: Inline[]): string {
  return text.map((piece) => piece.text).join("");
}

function blocks(lines: string[]): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "" || /^<!--.*-->$/.test(line.trim())) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^``` *$/.test(lines[i]!); i++) body.push(lines[i]!);
      i++;
      // After the language, the file the block shows: ```json lobby.json
      out.push({ kind: "code", label: fence[1]!.trim().split(/\s+/).slice(1).join(" "), text: body.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      out.push({ kind: "heading", level: heading[1]!.length as 1 | 2 | 3 | 4, text: inline(heading[2]!.trim()) });
      i++;
      continue;
    }
    if (line.startsWith("|") && DIVIDER.test(lines[i + 1] ?? "")) {
      const head = cells(line);
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length && lines[i]!.startsWith("|"); i++) rows.push(cells(lines[i]!));
      out.push({ kind: "table", head, rows });
      continue;
    }
    const first = ITEM.exec(line);
    if (first) {
      const ordered = first[1] !== "-";
      const items: Block[][] = [];
      while (i < lines.length) {
        const item = ITEM.exec(lines[i]!);
        if (!item || (item[1] !== "-") !== ordered) break;
        // The item's own lines: its first, then every line indented under it, blank lines between them kept.
        const width = item[1]!.length + 1;
        const own = [item[2]!];
        for (i++; i < lines.length; i++) {
          const next = lines[i]!;
          if (next.trim() === "") {
            const after = lines.slice(i).find((l) => l.trim() !== "");
            if (after === undefined || !/^ {2,}\S/.test(after)) break;
            own.push("");
          } else if (/^ {2,}\S/.test(next)) {
            own.push(next.slice(Math.min(width, next.length - next.trimStart().length)));
          } else {
            break;
          }
        }
        items.push(blocks(own));
        // A blank line between two items of one list.
        let skip = i;
        while (skip < lines.length && lines[skip]!.trim() === "") skip++;
        const after = ITEM.exec(lines[skip] ?? "");
        if (skip > i && after && (after[1] !== "-") === ordered) i = skip;
      }
      out.push({ kind: "list", ordered, items });
      continue;
    }
    const para = [line.trim()];
    for (i++; i < lines.length; i++) {
      const next = lines[i]!;
      if (next.trim() === "" || FENCE.test(next) || HEADING.test(next) || ITEM.test(next) || next.startsWith("|")) break;
      para.push(next.trim());
    }
    out.push({ kind: "para", text: inline(para.join(" ")) });
  }
  return out;
}

// A table row's cells: split at each | that is not inside `code`.
function cells(line: string): Inline[][] {
  const out: string[] = [];
  let cell = "";
  let code = false;
  for (const ch of line.trim().replace(/^\|/, "").replace(/\|$/, "")) {
    if (ch === "`") code = !code;
    if (ch === "|" && !code) {
      out.push(cell);
      cell = "";
    } else {
      cell += ch;
    }
  }
  out.push(cell);
  return out.map((text) => inline(text.trim()));
}

function inline(text: string): Inline[] {
  const out: Inline[] = [];
  let bold = false;
  let run = "";
  const flush = () => {
    if (run !== "") out.push(bold ? { text: run, bold: true } : { text: run });
    run = "";
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i) {
        flush();
        out.push(bold ? { text: text.slice(i + 1, end), code: true, bold: true } : { text: text.slice(i + 1, end), code: true });
        i = end;
        continue;
      }
    }
    if (ch === "*" && text[i + 1] === "*" && (bold || text.indexOf("**", i + 2) > i)) {
      flush();
      bold = !bold;
      i++;
      continue;
    }
    if (ch === "[") {
      const link = /^\[([^\]]+)\]\([^)\s]*\)/.exec(text.slice(i));
      if (link) {
        run += link[1]!;
        i += link[0].length - 1;
        continue;
      }
    }
    run += ch;
  }
  flush();
  return out;
}
