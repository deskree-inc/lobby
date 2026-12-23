// JSON with comments (JSONC), as a harness's own file may hold it: `//` and `/* */` comments and trailing commas,
// which JSON.parse refuses. Reading keeps where each object and member sits in the text, so one member can be put in or
// taken out with every other byte of the file left as it was.

export interface JsoncObject {
  open: number; // the `{`
  close: number; // the `}`
  members: JsoncMember[];
}

export interface JsoncMember {
  key: string;
  start: number; // the key's opening quote
  end: number; // just past the value
  comma?: number; // the comma after the value, a trailing one too
  object?: JsoncObject; // the value, when it is an object
}

// The value, and where the root object sits when the value is one. Throws on text that is not JSONC.
export function parseJsonc(text: string): { value: unknown; root?: JsoncObject } {
  const { plain, trailing } = blank(text);
  const chars = plain.split("");
  for (const comma of trailing) chars[comma] = " ";
  const value: unknown = JSON.parse(chars.join(""));
  const at = skipSpace(plain, 0);
  return plain[at] === "{" ? { value, root: readObject(plain, at).object } : { value };
}

// The text with one member put in as the object's first, on a line of its own indented like the first member's.
export function insertMember(text: string, object: JsoncObject, member: string): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const first = object.members[0];
  const indent = (first && indentBefore(text, first.start)) ?? deeper(text, object.open);
  const at = object.open + 1;
  return `${text.slice(0, at)}${eol}${indent}${member}${first ? "," : ""}${text.slice(at)}`;
}

// The text with the member taken out, with the comma after it, or else the one before it, and with its line when
// nothing else is left on it. It undoes insertMember byte for byte.
export function removeMember(text: string, object: JsoncObject, member: JsoncMember): string {
  let from = member.start;
  let to = member.comma === undefined ? member.end : member.comma + 1;
  const line = lineStart(text, from);
  if (/^[ \t]*$/.test(text.slice(line, from))) {
    const rest = /^[ \t]*\r?\n/.exec(text.slice(to));
    if (rest) {
      from = line;
      to += rest[0].length;
    } else {
      from = line - (text[line - 2] === "\r" ? 2 : 1);
    }
  }
  const out = text.slice(0, from) + text.slice(to);
  const before = object.members[object.members.indexOf(member) - 1]?.comma;
  if (member.comma !== undefined || before === undefined) return out;
  return out.slice(0, before) + out.slice(before + 1);
}

// Comments become spaces, so every index stays where it was. The commas just before a `}` or `]` are listed apart:
// JSON.parse must not see them, but a member's comma is one of them.
function blank(text: string): { plain: string; trailing: number[] } {
  const chars = text.split("");
  const trailing: number[] = [];
  let last = -1; // the last two characters outside strings, comments and white space
  let beforeLast = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
      const line = text[i + 1] === "/";
      const found = line ? text.indexOf("\n", i) : text.indexOf("*/", i + 2);
      if (found === -1 && !line) throw new SyntaxError("A comment is not closed");
      const end = found === -1 ? text.length : line ? found : found + 2;
      chars.fill(" ", i, end);
      i = end - 1;
      continue;
    }
    if (c === " " || c === "\t" || c === "\n" || c === "\r") continue;
    if ((c === "}" || c === "]") && text[last] === "," && beforeLast !== -1 && !"{[,".includes(text[beforeLast])) {
      trailing.push(last);
    }
    beforeLast = last;
    last = i;
    if (c === '"') i = skipString(text, i) - 1;
  }
  return { plain: chars.join(""), trailing };
}

// Over text JSON.parse has taken once its trailing commas are gone.
function readObject(s: string, open: number): { object: JsoncObject; end: number } {
  const members: JsoncMember[] = [];
  let i = skipSpace(s, open + 1);
  while (s[i] !== "}") {
    const start = i;
    const keyEnd = skipString(s, i);
    const member: JsoncMember = { key: JSON.parse(s.slice(start, keyEnd)) as string, start, end: 0 };
    i = skipSpace(s, skipSpace(s, keyEnd) + 1);
    if (s[i] === "{") {
      const inner = readObject(s, i);
      member.object = inner.object;
      i = inner.end;
    } else {
      i = skipValue(s, i);
    }
    member.end = i;
    i = skipSpace(s, i);
    if (s[i] === ",") {
      member.comma = i;
      i = skipSpace(s, i + 1);
    }
    members.push(member);
  }
  return { object: { open, close: i, members }, end: i + 1 };
}

function skipValue(s: string, i: number): number {
  if (s[i] === '"') return skipString(s, i);
  if (s[i] !== "[" && s[i] !== "{") {
    while (i < s.length && !" \t\n\r,}]".includes(s[i])) i++;
    return i;
  }
  let depth = 0;
  do {
    if (s[i] === '"') {
      i = skipString(s, i);
      continue;
    }
    if (s[i] === "[" || s[i] === "{") depth++;
    if (s[i] === "]" || s[i] === "}") depth--;
    i++;
  } while (depth > 0);
  return i;
}

// From a string's opening quote to just past its closing one, or the end of the text.
function skipString(s: string, i: number): number {
  for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === "\\") i++;
  return i + 1;
}

function skipSpace(s: string, i: number): number {
  while (s[i] === " " || s[i] === "\t" || s[i] === "\n" || s[i] === "\r") i++;
  return i;
}

function lineStart(text: string, i: number): number {
  return text.lastIndexOf("\n", i - 1) + 1;
}

// The white space before a member that starts its line; undefined when something else comes first on that line.
function indentBefore(text: string, i: number): string | undefined {
  const before = text.slice(lineStart(text, i), i);
  return /^[ \t]*$/.test(before) ? before : undefined;
}

// One step deeper than the line that holds the `{`: a tab in a file indented with tabs, two spaces otherwise.
function deeper(text: string, open: number): string {
  const indent = /^[ \t]*/.exec(text.slice(lineStart(text, open)))?.[0] ?? "";
  return indent + (indent.includes("\t") ? "\t" : "  ");
}
