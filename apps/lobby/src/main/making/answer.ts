// Reads the files of an app out of an agent's answer (ADR 0104). The agent is given a read-only task and writes nothing:
// it gives each file as text between two marks, and Lobby, which chooses the folder, writes it. So where an agent may
// write is never the agent's to say, whichever agent it is. A name that isn't a plain path inside the app is refused
// here, before anything looks at a disk.
export const FILE_MARK = /^=== FILE (.{1,200}?) ===$/;
export const END_FILE = "=== END FILE ===";
export const DELETE_MARK = /^=== DELETE (.{1,200}?) ===$/;
export const NOTES_MARK = "=== NOTES ===";
export const END_NOTES = "=== END NOTES ===";

const MAX_FILES = 200;
const MAX_FILE = 1024 * 1024;             // characters in one file
const MAX_ALL = 4 * 1024 * 1024;          // and in all of them
const MAX_LINE = 1024 * 1024;             // a line that never ends is the agent's mistake, not a file
const MAX_NOTES = 6;
const MAX_NOTE = 200;

// What a microapp may be made of here: text Lobby serves. A picture is an SVG, which is text.
const TYPES = ["html", "js", "mjs", "css", "json", "svg", "md", "txt"];
// Each part starts with a letter, a digit or an underscore, so no part is hidden, "." or "..".
const PART = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
// Files that agents take instructions from when they find them. The second look must take none from the app it reads.
const FOR_AGENTS = /^(?:agents?|claude|context|gemini|codex|copilot-instructions)(?:\.[a-z0-9-]+)?\.md$/i;
// Names Windows keeps for devices, with any extension.
const DEVICE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;

// The path as Lobby will use it, or undefined: relative, forward slashes, at most four folders deep, of a type above.
export function appPath(raw: string): string | undefined {
  const path = raw.trim().replace(/^\.\//, "").replace(/^app\//, "");
  if (path.length === 0 || path.length > 160) return undefined;
  const parts = path.split("/");
  if (parts.length > 5 || parts[0] === "_lobby") return undefined;
  if (!parts.every((p) => PART.test(p) && !p.endsWith(".") && !DEVICE.test(p))) return undefined;
  const name = parts.at(-1)!;
  if (FOR_AGENTS.test(name)) return undefined;
  const dot = name.lastIndexOf(".");
  return dot > 0 && TYPES.includes(name.slice(dot + 1).toLowerCase()) ? path : undefined;
}

export interface AnswerSink {
  writing(path: string): void;                  // a file has begun
  file(path: string, text: string): void;       // and is whole
  remove(path: string): void;
}
export interface AnswerEnd {
  notes: string[];
  refused: number;       // names that aren't a path inside the app, files past a limit
  cut: boolean;          // a file was begun and never finished, there or in a later message
}

// Fed the agent's text as it comes. `message` is which of the agent's messages a piece is part of: a new one begins on a
// new line, so a mark at its start is seen, and a file left open by one is not finished by the next: it has to be given
// again, whole.
export function readAnswer(sink: AnswerSink): { push(text: string, message?: number): void; end(): AnswerEnd } {
  let rest: string[] = [];      // the line not ended yet, in the pieces it came in
  let length = 0;
  let last: number | undefined;
  let file: { path: string | undefined; lines: string[]; size: number } | undefined;
  let notes: string[] | undefined;
  const kept: string[] = [];
  let files = 0;
  let all = 0;
  let refused = 0;
  const lost = new Set<string>();

  function finish(): void {
    const f = file!;
    file = undefined;
    if (f.path === undefined) return;
    if (f.size > MAX_FILE || all + f.size > MAX_ALL || files >= MAX_FILES) {
      refused += 1;
      return;
    }
    files += 1;
    all += f.size;
    lost.delete(f.path);
    const lines = unfenced(f.lines, f.path);
    sink.file(f.path, lines.length === 0 ? "" : `${lines.join("\n")}\n`);
  }

  function line(raw: string): void {
    const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const mark = markIn(text);
    if (file !== undefined) {
      if (mark === END_FILE) return finish();
      // A next file begun with this one's end left out: this one is whole all the same.
      if (FILE_MARK.test(mark)) finish();
      else {
        file.size += text.length + 1;
        if (file.size <= MAX_FILE) file.lines.push(text);
        return;
      }
    }
    if (notes !== undefined) {
      if (mark === END_NOTES) notes = undefined;
      else if (kept.length < MAX_NOTES) {
        const note = plain(text.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, ""), MAX_NOTE);
        if (note !== "") kept.push(note);
      }
      if (!FILE_MARK.test(mark)) return;
      notes = undefined;
    }
    if (mark === NOTES_MARK) {
      kept.length = 0;
      notes = [];
      return;
    }
    const gone = DELETE_MARK.exec(mark);
    if (gone) {
      const path = appPath(gone[1]!);
      if (path === undefined) refused += 1;
      else sink.remove(path);
      return;
    }
    const begun = FILE_MARK.exec(mark);
    if (!begun) return;
    const path = appPath(begun[1]!);
    if (path === undefined) refused += 1;
    else sink.writing(path);
    file = { path, lines: [], size: 0 };
  }

  function endLine(): void {
    if (length > 0) line(rest.join(""));
    rest = [];
    length = 0;
  }
  // A file nothing will finish now.
  function leave(): void {
    if (file?.path !== undefined) lost.add(file.path);
    file = undefined;
  }

  return {
    push(text, message) {
      if (last !== undefined && message !== undefined && message !== last) {
        endLine();
        leave();
        notes = undefined;
      }
      if (message !== undefined) last = message;
      // Only the new piece is looked through, so a long line in many small pieces costs no more than a short one.
      const lines = text.split("\n");
      const tail = lines.pop()!;
      if (lines.length > 0) {
        line(rest.join("") + lines[0]!);
        rest = [];
        length = 0;
        for (const l of lines.slice(1)) line(l);
      }
      if (tail !== "") rest.push(tail);
      length += tail.length;
      if (length > MAX_LINE) {
        if (file !== undefined) file.size += MAX_FILE + 1;
        rest = [];
        length = 0;
      }
    },
    end() {
      endLine();
      leave();
      return { notes: [...kept], refused, cut: lost.size > 0 };
    },
  };
}

// A line as a mark, without the bold, the backticks or the indent an agent used to Markdown may put around one.
const markIn = (text: string): string => (text.includes("===") ? text.trim().replace(/^[*`]+\s*|\s*[*`]+$/g, "") : "");

// Such an agent may put a file's text in a code block of its own: its two lines are not the file's, and the second may
// have come after the file's end. In a Markdown file only a block around the whole of it is taken off.
function unfenced(lines: string[], path: string): string[] {
  let from = 0;
  let to = lines.length;
  while (from < to && lines[from]!.trim() === "") from++;
  while (to > from && lines[to - 1]!.trim() === "") to--;
  const opens = to > from && /^```[\w-]*$/.test(lines[from]!.trim());
  const closes = to - from >= 2 && lines[to - 1]!.trim() === "```";
  if (path.endsWith(".md")) return opens && closes ? lines.slice(from + 1, to - 1) : lines;
  return opens || closes ? lines.slice(opens ? from + 1 : from, closes ? to - 1 : to) : lines;
}

// An agent's words as one line of plain text: no control, format or line-break character, cut at `max`.
export function plain(text: string, max: number): string {
  const one = text.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  const chars = [...one];
  return chars.length <= max ? one : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

export type Reading = { clear: true; problems: string[] } | { clear: false };

const FINDING = /^\s*(?:[-*•]\s*)?PROBLEM:\s*(.+)$/;
const NOTHING = /^\s*(?:[-*•]\s*)?NOTHING FOUND\.?\s*$/;
const MAX_PROBLEMS = 6;
const MAX_PROBLEM = 280;

// What the agent that read the app through answered: a line for each problem, or the one line that says there is none.
// Anything else is no clear answer, which the page says; it is never taken for "nothing found".
export function readFindings(text: string): Reading {
  const lines = text.split(/\r?\n/);
  const problems = lines.flatMap((l) => {
    const found = FINDING.exec(l.replace(/\*\*/g, ""));
    const words = found ? plain(found[1]!, MAX_PROBLEM) : "";
    return words === "" ? [] : [words];
  });
  if (problems.length > 0) return { clear: true, problems: [...new Set(problems)].slice(0, MAX_PROBLEMS) };
  return lines.some((l) => NOTHING.test(l.replace(/\*\*/g, ""))) ? { clear: true, problems: [] } : { clear: false };
}

// Which of the problems found before a second reading says are still there, by their numbers.
export function readStill(text: string): number[] {
  return [...text.replace(/\*\*/g, "").matchAll(/^\s*(?:[-*•]\s*)?STILL THERE:?\s*((?:#?\d{1,2}(?:\s*(?:,|&|and)\s*)*)+)/gim)]
    .flatMap((m) => [...m[1]!.matchAll(/\d+/g)].map((n) => Number(n[0])));
}
