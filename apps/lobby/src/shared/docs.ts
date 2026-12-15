// The Docs tab's text (ADR 0061): docs/microapps/README.md for the person, then docs/microapps/guide.md as its
// reference, in one Markdown text. The board draws it and "Copy for your agent" copies it, so both are the same words.

// In README.md, the line the guide takes the place of. What follows it there is for a reader on GitHub.
export const GUIDE_FOLLOWS = "<!-- In Lobby's Docs tab the guide follows here. -->";
// The README's last section, which the guide continues. The tab marks it "For agents".
export const REFERENCE = "Reference";

// What opens the tab is called, in Home's + menu and on Settings' Microapps page.
export const DOCS_LINK = "How to build apps";

export type Docs = { ok: true; markdown: string } | { ok: false };

// The guide from its first section on, each heading one level down so its sections sit under the README's Reference.
// The guide's own title and opening lines are left out: the README's Reference says the same.
export function docsMarkdown(readme: string, guide: string): string {
  const top = readme.replace(/\r\n?/g, "\n").split(GUIDE_FOLLOWS)[0]!.trimEnd();
  const out: string[] = [];
  let fenced = false;
  let started = false;
  for (const line of guide.replace(/\r\n?/g, "\n").split("\n")) {
    if (line.startsWith("```")) fenced = !fenced;
    if (!started && (fenced || !line.startsWith("## "))) continue;
    started = true;
    out.push(!fenced && /^#{1,3} /.test(line) ? `#${line}` : line);
  }
  return `${top}\n\n${out.join("\n").trim()}\n`;
}
