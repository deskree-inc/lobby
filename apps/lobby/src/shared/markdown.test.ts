import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { docsMarkdown, GUIDE_FOLLOWS, REFERENCE } from "./docs";
import { parseMarkdown, plain, type Block } from "./markdown";

const file = (name: string) => readFileSync(fileURLToPath(new URL(`../../../../docs/microapps/${name}`, import.meta.url)), "utf8");

it("reads headings, paragraphs and the three inline marks", () => {
  expect(parseMarkdown("## A `b` c\n\nOne **two `three`** four\nfive [six](seven.md).")).toEqual([
    { kind: "heading", level: 2, text: [{ text: "A " }, { text: "b", code: true }, { text: " c" }] },
    { kind: "para", text: [{ text: "One " }, { text: "two ", bold: true }, { text: "three", code: true, bold: true }, { text: " four five six." }] },
  ]);
});

it("leaves a lone mark as the characters typed", () => {
  expect(parseMarkdown("a ** b ` c [d] e")).toEqual([{ kind: "para", text: [{ text: "a ** b ` c [d] e" }] }]);
});

it("reads a fenced block as it is, with the file it names", () => {
  expect(parseMarkdown("```json lobby.json\n{ \"a\": 1 }\n\n# not a heading\n```\nafter")).toEqual([
    { kind: "code", label: "lobby.json", text: "{ \"a\": 1 }\n\n# not a heading" },
    { kind: "para", text: [{ text: "after" }] },
  ]);
});

it("reads a list whose items hold more blocks", () => {
  const [list] = parseMarkdown("1. **One.** First:\n\n   ```\n   run it\n   ```\n\n2. Two\n3. Three\n\nafter") as [Extract<Block, { kind: "list" }>];
  expect(list.ordered).toBe(true);
  expect(list.items).toHaveLength(3);
  expect(list.items[0]).toEqual([
    { kind: "para", text: [{ text: "One.", bold: true }, { text: " First:" }] },
    { kind: "code", label: "", text: "run it" },
  ]);
  expect(parseMarkdown("- a\n- b\n\n1. c")).toHaveLength(2);
});

it("reads a table, and a | inside code stays in its cell", () => {
  expect(parseMarkdown("| A | B |\n|---|---|\n| `x | y` | z |")).toEqual([
    { kind: "table", head: [[{ text: "A" }], [{ text: "B" }]], rows: [[[{ text: "x | y", code: true }], [{ text: "z" }]]] },
  ]);
});

it("the Docs tab's text is the README up to its mark, then the guide one level down", () => {
  const readme = file("README.md");
  const guide = file("guide.md");
  expect(readme).toContain(GUIDE_FOLLOWS);
  const docs = parseMarkdown(docsMarkdown(readme, guide));
  const headings = docs.filter((b) => b.kind === "heading");
  // One title, the README's; its last section is the reference, and every guide section sits under it.
  expect(headings.filter((h) => h.level === 1).map((h) => plain(h.text))).toEqual(["Lobby and its apps"]);
  const sections = headings.filter((h) => h.level === 2).map((h) => plain(h.text));
  expect(sections.at(-1)).toBe(REFERENCE);
  const under = headings.slice(headings.findIndex((h) => h.level === 2 && plain(h.text) === REFERENCE) + 1);
  expect(under.every((h) => h.level > 2)).toBe(true);
  const guideSections = parseMarkdown(guide).filter((b) => b.kind === "heading" && b.level === 2).map((h) => plain((h as Extract<Block, { kind: "heading" }>).text));
  expect(under.filter((h) => h.level === 3).map((h) => plain(h.text))).toEqual(["Start here", ...guideSections]);
  // The guide's parts of parts are the page's smallest headings: it has no smaller one to push down.
  expect(guide).not.toMatch(/^#{4,} /m);
  // Nothing of the README's note for GitHub, and no table or fence left unread.
  expect(docsMarkdown(readme, guide)).not.toContain("the microapp guide](guide.md)");
  const texts = docs.flatMap((b) => (b.kind === "para" ? [plain(b.text)] : []));
  expect(texts.filter((t) => t.startsWith("|") || t.startsWith("```"))).toEqual([]);
});
