import { describe, expect, it } from "vitest";
import { appPath, plain, readAnswer, readFindings, readStill } from "./answer";

// Feeds an answer in pieces of `size`, as an agent streams it.
function read(text: string, size = text.length) {
  const files: Record<string, string> = {};
  const begun: string[] = [];
  const removed: string[] = [];
  const answer = readAnswer({ writing: (p) => begun.push(p), file: (p, t) => { files[p] = t; }, remove: (p) => removed.push(p) });
  for (let i = 0; i < text.length; i += size) answer.push(text.slice(i, i + size), 0);
  return { files, begun, removed, end: answer.end() };
}

const ANSWER = `Here is the app.

=== FILE lobby.json ===
{ "id": "a" }
=== END FILE ===

=== FILE lib/draw.js ===
const s = "=== not a mark";

export const a = 1;
=== END FILE ===
=== DELETE old.js ===
=== NOTES ===
- It counts in minutes.
2. It keeps **nothing**.
=== END NOTES ===
Done.
`;

describe("the files in an answer", () => {
  it.each([1, 7, 100_000])("are read however the text is cut (%i characters at a time)", (size) => {
    const { files, begun, removed, end } = read(ANSWER, size);
    expect(files).toEqual({ "lobby.json": "{ \"id\": \"a\" }\n", "lib/draw.js": "const s = \"=== not a mark\";\n\nexport const a = 1;\n" });
    expect(begun).toEqual(["lobby.json", "lib/draw.js"]);
    expect(removed).toEqual(["old.js"]);
    expect(end).toEqual({ notes: ["It counts in minutes.", "It keeps **nothing**."], refused: 0, cut: false });
  });

  it("loses the code fence an agent put around a file's text, and no other", () => {
    expect(read("=== FILE a.js ===\n```js\nlet a;\n```\n=== END FILE ===").files).toEqual({ "a.js": "let a;\n" });
    expect(read("=== FILE a.md ===\ntext\n```js\nlet a;\n```\n=== END FILE ===").files).toEqual({ "a.md": "text\n```js\nlet a;\n```\n" });
  });

  it("reads Windows line ends, and a file whose end was left out before the next one", () => {
    expect(read("=== FILE a.js ===\r\nlet a;\r\n=== FILE b.js ===\r\nlet b;\r\n=== END FILE ===\r\n").files)
      .toEqual({ "a.js": "let a;\n", "b.js": "let b;\n" });
  });

  it("says when it stopped in the middle of a file, and doesn't give that file", () => {
    const { files, end } = read("=== FILE a.js ===\nlet a;\n=== END FILE ===\n=== FILE b.js ===\nlet b");
    expect(files).toEqual({ "a.js": "let a;\n" });
    expect(end.cut).toBe(true);
  });

  it("begins each of the agent's messages on a new line", () => {
    const files: string[] = [];
    const answer = readAnswer({ writing: () => undefined, file: (p) => files.push(p), remove: () => undefined });
    answer.push("I will write it now.", 0);
    answer.push("=== FILE a.js ===\nlet a;\n=== END FILE ===", 1);
    answer.end();
    expect(files).toEqual(["a.js"]);
  });

  it("doesn't finish a file in another message: it has to be given again", () => {
    const files: Record<string, string> = {};
    const answer = readAnswer({ writing: () => undefined, file: (p, t) => { files[p] = t; }, remove: () => undefined });
    answer.push("=== FILE a.js ===\nconst na", 0);
    answer.push("Continuing where I stopped:\nme = 2;\n=== END FILE ===\n", 1);
    expect(files).toEqual({});
    answer.push("=== FILE a.js ===\nconst name = 2;\n=== END FILE ===\n", 2);
    expect(files).toEqual({ "a.js": "const name = 2;\n" });
    expect(answer.end().cut).toBe(false);
  });

  it("reads marks in bold, in backticks or indented, and a fence closed after the file's end", () => {
    expect(read("**=== FILE a.js ===**\nlet a;\n**=== END FILE ===**\n  `=== FILE b.js ===`\n```js\nlet b;\n  `=== END FILE ===`\n```\n").files)
      .toEqual({ "a.js": "let a;\n", "b.js": "let b;\n" });
  });

  it("costs no more for a long line in many small pieces", () => {
    const start = Date.now();
    read(`=== FILE a.js ===\n${"x".repeat(900_000)}\n=== END FILE ===`, 4);
    expect(Date.now() - start).toBeLessThan(3_000);
  });

  it("refuses a file or a delete outside the app, and goes on", () => {
    const { files, begun, removed, end } = read("=== FILE ../../.bashrc ===\nbad\n=== END FILE ===\n=== DELETE /etc/hosts ===\n=== FILE a.js ===\nlet a;\n=== END FILE ===");
    expect(files).toEqual({ "a.js": "let a;\n" });
    expect(begun).toEqual(["a.js"]);
    expect(removed).toEqual([]);
    expect(end.refused).toBe(2);
  });

  it("refuses a file past the limits", () => {
    const { files, end } = read(`=== FILE big.js ===\n${"x".repeat(600_000)}\n${"x".repeat(600_000)}\n=== END FILE ===\n=== FILE a.js ===\nlet a;\n=== END FILE ===`);
    expect(Object.keys(files)).toEqual(["a.js"]);
    expect(end.refused).toBe(1);
    const many = Array.from({ length: 230 }, (_, i) => `=== FILE f${i}.js ===\nx\n=== END FILE ===`).join("\n");
    expect(Object.keys(read(many).files)).toHaveLength(200);
  });
});

describe("a path inside an app", () => {
  it.each(["page.html", "lib/a.js", "a/b/c/d/e.css", "ICON.svg", "_x/a-b.min.js", "2048.js"])("takes %s", (p) => expect(appPath(p)).toBe(p));
  it("drops ./ and app/ in front", () => expect([appPath("./page.js"), appPath("app/page.js")]).toEqual(["page.js", "page.js"]));
  it.each(["", "/etc/passwd", "../a.js", "a/../../b.js", "a//b.js", "a/./b.js", ".env", ".git/config.txt", "a/.hidden.js", "C:/a.js", "a\\b.js",
    "~/a.js", "a.sh", "a", "a.js/", "nul.js", "COM1.txt", "a/aux.md", "a.js ​x.js", "a b.js", "a.exe", "_lobby/lobby.js", "a/b/c/d/e/f.js",
    "a./b.js", `${"a".repeat(80)}.js`, "a\u0000.js", "ä.js", "$HOME/a.js", "AGENTS.md", "lib/Claude.md", "GEMINI.md", "agents.override.md", "CONTEXT.md", "lib/Agent.md"])("refuses %j", (p) => expect(appPath(p)).toBeUndefined());
});

describe("a read-through", () => {
  it("is a line for each problem, or the line that says there is none", () => {
    expect(readFindings("I read it.\nPROBLEM: It stops.\n- **PROBLEM:** It\u202E forgets.\nPROBLEM: It stops.")).toEqual({ clear: true, problems: ["It stops.", "It forgets."] });
    expect(readFindings("NOTHING FOUND")).toEqual({ clear: true, problems: [] });
    expect(readFindings("**NOTHING FOUND.**")).toEqual({ clear: true, problems: [] });
  });
  it("is unclear when it says anything else, never nothing found", () => {
    expect(readFindings("Looks good to me, nothing found that matters.")).toEqual({ clear: false });
    expect(readFindings("")).toEqual({ clear: false });
  });
  it("keeps the problems when it also says nothing was found", () => {
    expect(readFindings("NOTHING FOUND\nPROBLEM: It stops.")).toEqual({ clear: true, problems: ["It stops."] });
  });
  it("is cut at six problems", () => {
    const r = readFindings(Array.from({ length: 9 }, (_, i) => `PROBLEM: ${i}${"x".repeat(400)}`).join("\n"));
    expect(r.clear && r.problems.map((p) => [...p].length)).toEqual([280, 280, 280, 280, 280, 280]);
  });
});

it("reads which problems are still there, however they are numbered", () => {
  expect(readStill("STILL THERE: 2")).toEqual([2]);
  expect(readStill("**STILL THERE: 1, 3 and 4**\n- STILL THERE #5: the timer runs 30 seconds")).toEqual([1, 3, 4, 5]);
  expect(readStill("Nothing is still there: 2")).toEqual([]);
});

it("makes one plain line of an agent's words", () => {
  expect(plain(" a\u0007\n\tb\u2028c ", 20)).toBe("a b c");
  expect(plain("abcdef", 4)).toBe("abc…");
});
