// The Docs tab's page (ADR 0061), from docs/mockups/docs-tab.html: Lobby's README and, under it, the microapp guide,
// drawn from one Markdown text main read from Lobby's own files. A list on the left names the sections and marks the
// one being read; it stays in view, and all of it fits there. Every word is set as text: the Markdown is read into blocks (src/shared/markdown.ts) and no piece of
// it is ever markup. The page does nothing but scroll and ask main to copy that same text.
import { REFERENCE, type Docs } from "../../shared/docs";
import { parseMarkdown, plain, type Block, type Inline } from "../../shared/markdown";

export type DocsText = Docs | "loading";
const COPIED_MS = 2_000; // as the board's Copy invitation
export interface DocsActions {
  copy(): Promise<boolean>;   // the page's Markdown to the clipboard, by main
  retry(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, className: string, act: () => void): HTMLButtonElement {
  const b = el("button", className, label);
  b.type = "button";
  b.addEventListener("click", act);
  return b;
}

// A page's title, where the keyboard lands when the tab opens.
function title(text: string): HTMLElement {
  const h = el("h1", "", text);
  h.tabIndex = -1;
  return h;
}

export function docsNodes(docs: DocsText, act: DocsActions): Node[] {
  const grid = el("div", "x-docs-grid");
  const prose = el("article", "x-docs-prose");
  if (docs === "loading" || !docs.ok) {
    grid.classList.add("is-plain");
    prose.append(title("Docs"), docs === "loading" ? el("p", "lead", "Reading…")
      : el("p", "lead", "Lobby couldn't read its docs."));
    if (docs !== "loading") prose.append(button("Try again", "c-btn", act.retry));
    grid.append(prose);
    return [grid];
  }

  const blocks = parseMarkdown(docs.markdown);
  const firstSection = blocks.findIndex((b) => b.kind === "heading" && b.level === 2);
  const top = firstSection === -1 ? blocks : blocks.slice(0, firstSection);
  const name = top.find((b) => b.kind === "heading" && b.level === 1);
  const lead = top.find((b) => b.kind === "para");

  const head = el("header");
  head.append(title(name?.kind === "heading" ? plain(name.text) : "Docs"));
  if (lead?.kind === "para") head.append(inlineInto(el("p", "lead"), lead.text));
  // What Copy does, then how it went for a moment, then what it does again, so a second copy is answered too.
  const SAYS = "Copies this page as Markdown.";
  const said = el("span", "", SAYS);
  said.setAttribute("aria-live", "polite");
  let saidTimer: number | undefined;
  const meta = el("div", "meta");
  meta.append(button("Copy for your agent", "c-btn", () => {
    void act.copy().catch(() => false).then((ok) => {
      said.textContent = ok ? "Copied." : "Lobby couldn't copy it.";
      clearTimeout(saidTimer);
      saidTimer = window.setTimeout(() => { said.textContent = SAYS; }, COPIED_MS);
    });
  }), said);
  head.append(meta);
  prose.append(head);

  const rail = el("nav", "x-docs-rail");
  rail.setAttribute("aria-label", "On this page");
  const links = el("ol");
  rail.append(links);
  const ids = new Set<string>();
  const anchor = (text: string): string => {
    const base = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "part";
    let id = `docs-${base}`;
    for (let n = 2; ids.has(id); n++) id = `docs-${base}-${n}`;
    ids.add(id);
    return id;
  };
  // A link of the list: it brings its part to the top and puts the keyboard, and a screen reader, on its heading.
  const link = (text: string, target: HTMLElement, heading: HTMLElement, sub: boolean) => {
    const a = el("a", sub ? "sub" : "", text);
    a.title = text;
    a.href = `#${target.id}`;
    a.dataset.for = target.id;
    heading.tabIndex = -1;
    a.addEventListener("click", (event) => {
      event.preventDefault();
      target.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
      heading.focus({ preventScroll: true });
    });
    const li = el("li");
    li.append(a);
    links.append(li);
  };

  // One section for each second-level heading, numbered in order.
  let section: HTMLElement | undefined;
  let reference = false;
  let count = 0;
  for (const block of firstSection === -1 ? [] : blocks.slice(firstSection)) {
    if (block.kind === "heading" && block.level === 2) {
      const text = plain(block.text);
      reference = text === REFERENCE;
      section = el("section");
      section.id = anchor(text);
      if (reference) section.append(el("span", "c-tag", "For agents"));
      const heading = inlineInto(el("h2"), block.text);
      section.append(el("p", "num", String(++count).padStart(2, "0")), heading);
      prose.append(section);
      link(reference ? `${text}, for agents` : text, section, heading, false);
      continue;
    }
    if (section === undefined) continue;
    const node = blockNode(block, !reference);
    if (reference && block.kind === "heading" && block.level === 3) {
      node.id = anchor(plain(block.text));
      link(plain(block.text), node, node, true);
    }
    section.append(node);
  }

  grid.append(rail, prose);
  return [grid];
}

function inlineInto<T extends HTMLElement>(node: T, text: Inline[]): T {
  for (const piece of text) {
    let part: Node = document.createTextNode(piece.text);
    if (piece.code) part = el("code", "", piece.text);
    if (piece.bold) {
      const b = el("b");
      b.append(part);
      part = b;
    }
    node.append(part);
  }
  return node;
}

// A list item's first words when they are bold, without their full stop, and what follows them.
function named(item: Block[]): { name: Inline[]; rest: Inline[] } | undefined {
  const first = item[0];
  if (first?.kind !== "para" || first.text[0]?.bold !== true) return undefined;
  const end = first.text.findIndex((piece) => piece.bold !== true);
  const name = (end === -1 ? first.text : first.text.slice(0, end)).map((piece) => ({ ...piece }));
  const last = name[name.length - 1]!;
  last.text = last.text.replace(/\.$/, "");
  const rest = (end === -1 ? [] : first.text.slice(end)).map((piece) => ({ ...piece }));
  if (rest[0] !== undefined) rest[0].text = rest[0].text.trimStart();
  return { name, rest };
}

// `rich` is the README's part of the page: a list whose every item starts with a bold name is drawn as named rows,
// or as numbered steps. In the reference a list is a list.
function blockNode(block: Block, rich: boolean): HTMLElement {
  switch (block.kind) {
    case "heading":
      return inlineInto(el(block.level <= 3 ? "h3" : "h4"), block.text);
    case "para":
      return inlineInto(el("p"), block.text);
    case "code": {
      const box = el("div", "code");
      if (block.label !== "") box.append(el("div", "cap", block.label));
      box.append(el("pre", "c-code", block.text));
      return box;
    }
    case "table": {
      const table = el("table", block.head.length > 2 ? "tight" : "");
      const head = el("tr");
      for (const cell of block.head) head.append(inlineInto(el("th"), cell));
      const thead = el("thead");
      thead.append(head);
      const body = el("tbody");
      for (const row of block.rows) {
        const tr = el("tr");
        for (const cell of row) tr.append(inlineInto(el("td"), cell));
        body.append(tr);
      }
      table.append(thead, body);
      const scroll = el("div", "table");
      scroll.append(table);
      return scroll;
    }
    case "list": {
      const names = rich ? block.items.map(named) : [];
      const allNamed = rich && names.every((n) => n !== undefined);
      if (allNamed && !block.ordered) {
        const list = el("dl", "defs");
        block.items.forEach((item, i) => {
          const row = el("div");
          const said = inlineInto(el("dd"), names[i]!.rest);
          for (const more of item.slice(1)) said.append(blockNode(more, rich));
          row.append(inlineInto(el("dt"), names[i]!.name), said);
          list.append(row);
        });
        return list;
      }
      const list = el(block.ordered ? "ol" : "ul", allNamed ? "steps" : "");
      block.items.forEach((item, i) => {
        const li = el("li");
        const [first, ...more] = item;
        if (allNamed) li.append(inlineInto(el("span", "t"), names[i]!.name), inlineInto(el("span"), names[i]!.rest));
        else if (first?.kind === "para") inlineInto(li, first.text);
        else if (first !== undefined) li.append(blockNode(first, rich));
        for (const block of more) li.append(blockNode(block, rich));
        list.append(li);
      });
      return list;
    }
  }
}

// Marks the rail's link for the part of the page at the top of the view. Called on every scroll of the page.
export function markDocsRail(page: HTMLElement): void {
  const rail = page.querySelector<HTMLElement>(".x-docs-rail");
  if (rail === null) return;
  const links = [...rail.querySelectorAll<HTMLElement>("a")];
  const line = page.getBoundingClientRect().top + 96;
  let at = links[0];
  for (const a of links) {
    const target = document.getElementById(a.dataset.for ?? "");
    if (target !== null && target.getBoundingClientRect().top <= line) at = a;
  }
  for (const a of links) {
    a.classList.toggle("on", a === at);
    if (a === at) a.setAttribute("aria-current", "location");
    else a.removeAttribute("aria-current");
  }
}
