// The Community tab's pages for making an app (ADR 0104): asking for one, following it while an agent writes it, and
// trying, changing and adding it once it is there. What an agent or its app said (a name, a file, what it decided, what
// was found) is set as text and never as markup. Nothing here adds an app: Review and add asks Settings to open its
// review, as a Community app's does.
import { MAX_REQUEST, reachOf, requestFor, type ReachPlace } from "../../shared/community-page";
import { iconSvg, type IconName } from "../../shared/icons";
import { AGENT_LIMITS, AGENT_NAMES, MAX_CHANGE, type MakeAnswer, type MakeWith, type Making, type Problem } from "../../shared/making";

export interface MakingActions {
  list(): Making[];
  with(): MakeWith | undefined;                         // the agent a request would go to, once main has said
  make(words: string): Promise<MakeAnswer>;
  change(id: string, words: string): Promise<MakeAnswer>;
  fix(id: string): Promise<MakeAnswer>;
  retry(id: string): Promise<MakeAnswer>;
  stop(id: string): void;
  remove(id: string): void;
  tryIt(id: string): void;
  add(id: string): void;                                // Settings, on its review
  chooseAgent(): void;                                  // Settings, on Agents
  copyRequest(words: string): Promise<boolean>;
  show(view: string | null): void;
}

export const MAKE = "make";                             // the page that asks for an app
const MAKING = "making:";
export const makingView = (id: string): string => MAKING + id;
export const makingOf = (view: string | null): string | undefined => (view?.startsWith(MAKING) ? view.slice(MAKING.length) : undefined);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Constant markup only.
function icon(name: IconName, className = "ic"): Element {
  const template = document.createElement("template");
  template.innerHTML = iconSvg(name, className);
  return template.content.firstElementChild!;
}
function spinner(): Element {
  const template = document.createElement("template");
  template.innerHTML = '<svg class="c-spin" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M8 1.75a6.25 6.25 0 106.25 6.25"/></svg>';
  return template.content.firstElementChild!;
}

function button(label: string, className: string, act: () => void, glyph?: IconName): HTMLButtonElement {
  const b = el("button", className);
  b.type = "button";
  if (glyph !== undefined) b.append(icon(glyph));
  b.append(label);
  b.addEventListener("click", act);
  return b;
}

function title(text: string): HTMLElement {
  const h = el("h1", "", text);
  h.tabIndex = -1;
  h.dataset.key = "title";
  return h;
}

function crumbs(last: string, act: MakingActions): HTMLElement {
  const nav = el("nav", "c-crumbs");
  nav.setAttribute("aria-label", "Breadcrumb");
  const sep = el("span", "sep");
  sep.append(icon("chevron-right"));
  const cur = el("span", "cur", last);
  cur.setAttribute("aria-current", "page");
  nav.append(button("Community", "", () => act.show(null)), sep, cur);
  return nav;
}

const nameOf = (m: Making) => m.name ?? "Your app";
const things = (n: number) => (n === 1 ? "one thing" : `${n} things`);

// The app's own icon once it has one, else the first letters of its name, else a mark for one not named yet.
function logo(m: Making): HTMLElement {
  const box = el("span", "s-logo");
  box.setAttribute("aria-hidden", "true");
  if (m.icon !== undefined) {
    const img = el("img");
    img.alt = "";
    img.src = m.icon;
    box.append(img);
  } else if (m.name !== undefined) box.textContent = m.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]!.toUpperCase()).join("");
  else box.append(icon("sparkle"));
  return box;
}

// ---- Asking for one

// Which agent it runs on, and the way to another. Drawn again when main says which, or finds one missing.
function agentLine(act: MakingActions, action = "Runs on"): HTMLElement {
  const line = el("p", "x-make-agent");
  const agent = act.with();
  if (agent === undefined) return line;
  const name = AGENT_NAMES[agent.agent];
  const other = button(agent.ready ? "Change" : "Choose an agent", "x-comm-link", act.chooseAgent);
  other.dataset.key = "agent";
  if (agent.ready) {
    other.setAttribute("aria-label", "Change which agent makes it");
    line.append(icon("bot"), el("span", "", `${action} ${name} and uses your plan or credit.`), other);
    const limit = AGENT_LIMITS[agent.agent];
    if (limit !== undefined) line.append(el("span", "limit", limit));
  } else {
    line.classList.add("is-missing");
    line.append(icon("info"), el("span", "", `Lobby can’t find ${name}’s command-line program, so it can’t make the app here.`), other);
  }
  return line;
}

// What the person has typed and not sent yet, kept while this page of the board lives: never written anywhere.
let unsent = "";

// What was searched for, as the start of a request, unless one is already half written.
export function startWith(words: string): void {
  if (unsent.trim() === "") unsent = words.trim().slice(0, MAX_REQUEST);
}

// The box itself: on its own page, and under a search that found nothing, which `made` clears once its words have been
// taken. `refresh` draws only what the agent and an app under way change.
export function makeBox(act: MakingActions, prefill?: string, made?: () => void): { node: HTMLElement; refresh(): void } {
  const form = el("form", "x-make-box");
  const words = el("textarea", "c-textarea");
  words.id = "x-make-words";
  words.maxLength = MAX_REQUEST;
  words.rows = 3;
  words.placeholder = "A timer for our stand-up that shows whose turn it is and keeps us to 15 minutes";
  words.value = prefill ?? unsent;
  const label = el("label", "x-make-label", "What should the app do?");
  label.htmlFor = words.id;
  const said = el("p", "x-make-said");
  said.setAttribute("role", "status");
  const make = el("button", "c-btn primary");
  make.type = "submit";
  make.append(icon("sparkle"), "Make this app");
  const copy = button("Copy for another agent", "c-btn ghost", () => {
    void act.copyRequest(requestFor(words.value)).catch(() => false).then((ok) => {
      said.className = "x-make-said";
      said.textContent = ok ? "Copied, with Lobby’s guide. Paste it to any agent, then add the folder it makes." : "That couldn’t be copied. Try again.";
    });
  }, "copy");
  copy.title = "Your request with Lobby’s guide, for an agent outside Lobby";
  const line = el("div", "x-make-line");
  const busy = () => act.list().find((m) => m.state === "working");
  let sending = false;
  const sync = () => {
    const empty = words.value.trim() === "";
    make.disabled = empty || sending || act.with()?.ready !== true || busy() !== undefined;
    copy.disabled = empty;
  };
  words.addEventListener("input", () => {
    if (prefill === undefined) unsent = words.value;
    said.textContent = "";
    sync();
  });
  // Enter makes a new line in a request; with Ctrl or Command it sends it.
  words.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !make.disabled) form.requestSubmit(make);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (make.disabled) return;
    sending = true;
    sync();
    void act.make(words.value).catch((): MakeAnswer => ({ ok: false, reason: "Lobby couldn’t start this. Try again." })).then((answer) => {
      sending = false;
      sync();
      if (answer.ok) {
        unsent = "";
        made?.();
        act.show(makingView(answer.id));
        return;
      }
      said.className = "x-make-said is-error";
      said.textContent = answer.reason;
    });
  });
  const acts = el("div", "acts");
  acts.append(make, copy);
  form.append(label, words, line, acts, said);
  const refresh = () => {
    const had = line.contains(document.activeElement);
    const other = busy();
    if (other === undefined || sending) line.replaceChildren(agentLine(act));
    else {
      const see = button("See it", "x-comm-link", () => act.show(makingView(other.id)));
      const p = el("p", "x-make-agent");
      p.append(icon("info"), el("span", "", "Lobby is making another app. You can ask for this one when it has finished."), see);
      line.replaceChildren(p);
    }
    if (had) line.querySelector("button")?.focus();
    sync();
  };
  refresh();
  return { node: form, refresh };
}

const NEXT: [IconName, string, string][] = [
  ["pencil", "Your agent writes it", "It only reads and answers. Lobby saves the files, in a folder of their own."],
  ["search", "Lobby checks it", "It opens the app once, then your agent reads it again with fresh eyes. What is found goes back to be put right."],
  ["play", "You try it and decide", "Ask for changes as often as you like. It is only added when you have seen what it asks for and said yes."],
];

export function makePage(act: MakingActions): { nodes: Node[]; refresh(): void } {
  const box = makeBox(act);
  const next = el("ol", "x-make-next");
  for (const [glyph, name, line] of NEXT) {
    const li = el("li");
    const mark = el("span", "mark");
    mark.append(icon(glyph));
    const text = el("span", "text");
    text.append(el("span", "name", name), el("span", "line", line));
    li.append(mark, text);
    next.append(li);
  }
  return { nodes: [crumbs("Make an app", act), title("Make an app"),
    el("p", "x-make-lead", "Say what you would use it for, in your own words. One or two sentences are enough."), box.node,
    el("h2", "x-make-h2", "What happens next"), next], refresh: box.refresh };
}

// Under a search: the words are the person's search, ready to be made into an app.
export function makeInstead(act: MakingActions, query: string, made: () => void): { node: HTMLElement; refresh(): void } {
  const s = el("section", "x-make-instead");
  const box = makeBox(act, query, made);
  s.append(el("h2", "", "Have your agent make it"), el("p", "x-make-lead", "Your agent writes it, Lobby looks it over, and you try it before you add it."), box.node);
  return { node: s, refresh: box.refresh };
}

// ---- The person's own, at the top of the list

function stateWords(m: Making): string {
  if (m.state === "working") return `${doing(m)}…`;
  if (m.state === "failed") return "Couldn’t be made";
  if (m.state === "stopped") return "Stopped";
  return m.open.length === 0 ? "Ready to try" : `Ready to try, with ${things(m.open.length)} to look at`;
}

export function makingShelf(act: MakingActions): HTMLElement | undefined {
  const list = act.list();
  if (list.length === 0) return undefined;
  const s = el("section", "x-comm-shelf x-making-shelf");
  const top = el("div", "top");
  top.append(el("h2", "", "Made by you"), el("span", "line", "Not added yet"));
  const rows = el("div", "x-setlist");
  for (const m of list) {
    const r = button("", "x-comm-row x-set is-link", () => act.show(makingView(m.id)));
    r.dataset.id = makingView(m.id);
    r.dataset.key = makingView(m.id);
    const text = el("span", "text");
    text.append(el("span", "name", nameOf(m)), el("span", "line", stateWords(m)));
    r.append(logo(m), text);
    if (m.state === "working") r.append(spinner());
    else if (m.state === "ready") r.append(el("span", "s-badge is-update", "Try it"));
    r.append(icon("chevron-right", "ic chev"));
    rows.append(r);
  }
  s.append(top, rows);
  return s;
}

// ---- One being made, or made

function doing(m: Making): string {
  switch (m.step) {
    case "checking": return m.again ? "Checking it again" : "Checking it";
    case "trying": return m.again ? "Opening it again" : "Opening it to see that it starts";
    case "reading": return m.again ? "Reading it again" : "Reading it through";
    case "fixing": return "Putting right what was found";
    case "changing": return "Making the change";
    default: return "Writing it";
  }
}

const elapsed = (ms: number): string => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// The page is drawn again only when what it is about changes: a file's name or the clock moves on its own line, so a
// word half typed, the keyboard and the scroll stay.
export function makingPage(id: string, act: MakingActions): { nodes: Node[]; refresh(): void } {
  const page = el("div", "x-making");
  const said = el("p", "x-comm-hidden");
  said.setAttribute("role", "status");
  let drawn = "";
  let live: ((m: Making) => void) | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;

  function draw(first: boolean): void {
    const m = act.list().find((x) => x.id === id);
    if (m === undefined) return;
    const agent = act.with();
    const key = m.state === "working" ? JSON.stringify([m.state, m.step, m.again, m.change, m.name, m.asked, m.request])
      : JSON.stringify([{ ...m, picture: m.picture, writing: undefined, since: undefined }, agent]);
    if (key === drawn) return live?.(m);
    const was = first ? "" : drawn.slice(0, 14);
    drawn = key;
    clearInterval(clock);
    clock = undefined;
    live = undefined;
    const held = page.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key ?? "title" : undefined;
    const body = m.state === "working" ? working(m) : m.state === "ready" ? ready(m, act) : ended(m, act);
    page.replaceChildren(crumbs(m.name ?? (m.state === "working" ? "New app" : "Your app"), act), ...body);
    if (held !== undefined) (page.querySelector<HTMLElement>(`[data-key="${CSS.escape(held)}"]`) ?? page.querySelector<HTMLElement>("h1"))?.focus({ preventScroll: true });
    if (!first) said.textContent = m.state === "working" ? doing(m) : was === key.slice(0, 14) ? "" : `${nameOf(m)}: ${stateWords(m)}`;
  }

  function working(m: Making): Node[] {
    const top = el("div", "x-making-top");
    const words = el("div", "grow");
    words.append(title(m.name ?? "Making your app"));
    const about = m.asked ?? m.request;
    if (about !== undefined) words.append(quote(about));
    const stop = button("Stop", "c-btn", () => {
      stop.disabled = true;
      act.stop(m.id);
    });
    stop.dataset.key = "stop";
    top.append(logo(m), words, stop);

    const card = el("section", "x-making-card");
    const steps = el("ol", "x-making-steps");
    const detail = el("span", "line");
    const time = el("span", "time");
    time.setAttribute("aria-hidden", "true");
    // Where it is now. A second look has the first three behind it.
    const at = m.again ? 3 : m.step === "checking" || m.step === "trying" ? 1 : m.step === "reading" ? 2 : 0;
    const names = [m.change ? "Make the change" : "Write the app",
      "Check it and open it once", "Read it through", ...(m.again ? ["Put right what was found"] : [])];
    names.forEach((name, i) => {
      const li = el("li", i < at ? "is-done" : i === at ? "is-now" : "");
      const text = el("span", "text");
      const label = el("span", "name", name);
      text.append(label);
      if (i < at) label.append(el("span", "x-comm-hidden", ", done"));
      if (i === at) {
        li.setAttribute("aria-current", "step");
        text.append(detail);
      }
      li.append(i < at ? icon("check") : i === at ? spinner() : el("span", "ring"), text);
      if (i === at) li.append(time);
      steps.append(li);
    });
    card.append(steps);
    live = (now) => {
      const files = now.files.length;
      const count = files === 0 ? "" : ` · ${files} file${files === 1 ? "" : "s"} so far`;
      detail.textContent = now.writing !== undefined ? `Writing ${now.writing}${now.step === "writing" ? count : ""}`
        : now.step === "writing" ? (files === 0 ? `${AGENT_NAMES[now.agent]} is reading Lobby’s guide` : `${files} file${files === 1 ? "" : "s"} so far`)
        : now.step === "changing" || now.step === "fixing" ? `${AGENT_NAMES[now.agent]} is reading the app` : `${doing(now)}`;
      time.textContent = now.since === undefined ? "" : elapsed(Date.now() - now.since);
    };
    live(m);
    clock = setInterval(() => {
      if (!page.isConnected) {
        clearInterval(clock);
        return;
      }
      const now = act.list().find((x) => x.id === id);
      if (now !== undefined) live?.(now);
    }, 1000);
    return [top, card, el("p", "x-make-lead", "This takes a few minutes. Carry on with something else: Lobby tells you when it is ready to try."),
      el("p", "x-comm-fine", `${AGENT_NAMES[m.agent]} ${m.agent === "cursor" || m.agent === "antigravity" ? "is asked only to read" : "can only read"} here. Lobby writes the app’s files itself, in a folder of their own, and nothing is added until you say so.`)];
  }

  draw(true);
  return { nodes: [said, page], refresh: () => draw(false) };
}

function quote(text: string): HTMLElement {
  const q = el("p", "x-making-quote", text);
  q.title = text;
  return q;
}

// ---- Ready

function ready(m: Making, act: MakingActions): Node[] {
  const blocked = m.open.some((p) => p.by === "check");
  const side = el("aside", "x-comm-side");
  const box = el("div", "x-comm-id");
  const top = el("div", "top");
  const name = el("div", "grow");
  name.append(title(nameOf(m)), el("p", "s-lead", "Not added yet"));
  top.append(logo(m), name);
  const add = button("Review and add", "c-btn primary", () => act.add(m.id));
  add.dataset.key = "add";
  if (blocked) box.append(top, el("p", "under", "It can be added once what is still open is put right."));
  else box.append(top, add, el("p", "under", "You see every permission before you add it."));
  box.append(looked(m));
  const reach = el("ul", "x-comm-reach");
  for (const place of reachOf(m.asks)) reach.append(placeRow(place));
  side.append(box, el("h2", "", "What it asks to reach"), reach);

  const main = el("div", "x-comm-main");
  if (m.reason !== undefined) {
    const note = el("div", "c-callout warning x-making-note");
    note.append(icon("info"), el("span", "grow", m.reason));
    // The box to say it in is further down: the words that didn't happen are in it.
    if (m.unsent !== undefined) {
      const again = button("Say it again", "x-comm-link", () => main.querySelector<HTMLElement>("#x-making-words")?.focus());
      again.dataset.key = "again";
      note.append(again);
    }
    main.append(note);
  }
  main.append(picture(m, act));
  if (m.description) main.append(el("p", "about x-making-about", m.description));
  if (m.open.length > 0) main.append(openProblems(m, act));
  main.append(changeBox(m, act));
  if (m.assumed.length > 0) {
    main.append(el("h2", "x-making-h2", "What your agent decided for you"));
    const list = el("ul", "x-making-notes");
    for (const note of m.assumed) list.append(el("li", "", note));
    main.append(list);
  }
  if (m.request !== undefined) main.append(el("h2", "x-making-h2", "What you asked for"), quote(m.request));
  main.append(removeRow(m, act));
  const cols = el("div", "x-comm-app");
  cols.append(side, main);
  return [cols];
}

function picture(m: Making, act: MakingActions): HTMLElement {
  const b = button("", "x-making-pic", () => act.tryIt(m.id));
  b.dataset.key = "try";
  b.setAttribute("aria-label", `Try ${nameOf(m)}`);
  if (m.picture !== undefined) {
    const img = el("img");
    img.alt = "";
    img.draggable = false;
    img.src = m.picture;
    b.append(img);
  } else b.append(logo(m));
  const play = el("span", "c-btn");
  play.setAttribute("aria-hidden", "true");
  play.append(icon("play"), "Try it");
  const cap = el("span", "cap");
  cap.append(play, el("span", "", "Opens in a window of its own. Its permissions are off there, and nothing is kept."));
  b.append(cap);
  return b;
}

// What was looked at, in words that claim no more than was done.
function looked(m: Making): HTMLElement {
  const box = el("div", "x-comm-ready");
  const list = el("ul");
  const row = (state: "yes" | "no", name: string, line?: string) => {
    const li = el("li", `is-${state}`);
    const text = el("span", "text");
    text.append(el("span", "name", name));
    if (line !== undefined) text.append(el("span", "line", line));
    li.append(icon(state === "yes" ? "check" : "info"), text);
    list.append(li);
  };
  const by = (who: Problem["by"], of: readonly Problem[]) => of.filter((p) => p.by === who).length;
  const checked = by("check", m.open);
  if (checked > 0) row("no", "Lobby’s check found something");
  else row("yes", "Lobby’s check found no error");
  if (!m.tried) row("no", "It wasn’t opened to see that it starts");
  else if (by("trial", m.open) > 0) row("no", "It opens, with an error");
  else row("yes", "It opens without an error");
  const reader = AGENT_NAMES[m.readBy ?? m.agent];
  if (m.read === "clean") row("yes", `${reader} read it through`, by("reader", m.fixed) > 0 ? "What it found is put right" : "It found nothing");
  else if (m.read === "found") row("no", `${reader} read it through`, `It found ${things(by("reader", m.open))}`);
  else if (m.read === "unclear") row("no", `${reader} read it through`, "Its answer wasn’t clear");
  else row("no", "It wasn’t read through", m.read === "failed" ? "The second reading didn’t finish" : undefined);
  box.append(el("h2", "", "Looked over"), list);
  if (m.fixed.length > 0) {
    const more = el("details", "x-making-fixed");
    more.append(el("summary", "", `${m.fixed.length === 1 ? "One thing was" : `${m.fixed.length} things were`} put right`));
    const items = el("ul");
    for (const p of m.fixed) items.append(el("li", "", p.text));
    more.append(items);
    box.append(more);
  }
  box.append(el("p", "x-comm-fine", "A check and an agent’s reading can both miss things. What it can reach is what you allow when you add it."));
  return box;
}

function openProblems(m: Making, act: MakingActions): HTMLElement {
  const s = el("section", "x-making-open");
  const list = el("ul");
  for (const p of m.open) list.append(el("li", "", p.text));
  const said = el("p", "x-make-said is-error");
  said.setAttribute("role", "status");
  const fix = button(m.open.length === 1 ? "Ask to fix it" : "Ask to fix these", "c-btn", () => void send(fix, said, act.fix(m.id)));
  fix.dataset.key = "fix";
  const top = el("div", "top");
  const h = el("h2", "", m.open.length === 1 ? "One thing to look at" : `${m.open.length} things to look at`);
  top.append(icon("triangle-alert", "ic is-risk"), h, fix);
  s.append(top, list, said);
  return s;
}

// Sends something to main and says why when it is refused; when it isn't, the page changes by itself.
async function send(b: HTMLButtonElement, said: HTMLElement, answer: Promise<MakeAnswer>): Promise<boolean> {
  b.disabled = true;
  said.textContent = "";
  const a = await answer.catch((): MakeAnswer => ({ ok: false, reason: "Lobby couldn’t start this. Try again." }));
  b.disabled = false;
  if (!a.ok) said.textContent = a.reason;
  return a.ok;
}

// What is half typed for an app, by its number, so a redraw or another page of Community doesn't lose it.
const changes = new Map<string, string>();

function changeBox(m: Making, act: MakingActions): HTMLElement {
  const form = el("form", "x-make-box x-making-change");
  const words = el("textarea", "c-textarea");
  words.id = "x-making-words";
  words.dataset.key = "change";
  words.maxLength = MAX_CHANGE;
  words.rows = 2;
  words.placeholder = "Make the numbers bigger, and add a sound at the end";
  words.value = changes.get(m.id) ?? m.unsent ?? "";
  const label = el("label", "x-make-label", "Want something different?");
  label.htmlFor = words.id;
  const said = el("p", "x-make-said is-error");
  said.setAttribute("role", "status");
  const ask = el("button", "c-btn", "Ask for this change");
  ask.type = "submit";
  const sync = () => { ask.disabled = words.value.trim() === "" || act.with()?.ready === false; };
  words.addEventListener("input", () => {
    changes.set(m.id, words.value);
    said.textContent = "";
    sync();
  });
  words.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !ask.disabled) form.requestSubmit(ask);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (ask.disabled) return;
    const text = words.value;
    changes.delete(m.id);
    void send(ask, said, act.change(m.id, text)).then((ok) => { if (!ok) changes.set(m.id, text); });
  });
  sync();
  const acts = el("div", "acts");
  acts.append(ask, agentLine(act, "Goes to"));
  form.append(label, words, acts, said);
  return form;
}

function removeRow(m: Making, act: MakingActions): HTMLElement {
  const row = el("p", "x-making-remove");
  const ask = button("Delete this app", "x-comm-link is-quiet", () => {
    const yes = button("Delete it", "x-comm-link is-danger", () => {
      changes.delete(m.id);
      act.remove(m.id);
    });
    const no = button("Keep it", "x-comm-link is-quiet", () => {
      row.replaceChildren(ask);
      ask.focus();
    });
    row.replaceChildren(el("span", "", "Its files go for good."), yes, no);
    no.focus();
  });
  ask.dataset.key = "remove";
  row.append(ask);
  return row;
}

// ---- Stopped, or it couldn't be made

function ended(m: Making, act: MakingActions): Node[] {
  const top = el("div", "x-making-top");
  const words = el("div", "grow");
  const files = m.files.length === 0 ? "" : ` ${m.files.length === 1 ? "The file it wrote is" : `The ${m.files.length} files it wrote are`} kept for the next try.`;
  words.append(title(m.state === "failed" ? `${nameOf(m)} couldn’t be made` : m.reason !== undefined ? "This app wasn’t finished" : `You stopped ${m.name ?? "this one"}`),
    el("p", "x-make-lead", `${m.reason ?? ""}${files}`.trim()));
  top.append(logo(m), words);

  const form = el("form", "x-make-box");
  const text = el("textarea", "c-textarea");
  text.id = "x-making-again";
  text.dataset.key = "again";
  text.maxLength = MAX_REQUEST;
  text.rows = 3;
  text.value = changes.get(m.id) ?? m.request ?? "";
  const label = el("label", "x-make-label", m.request === undefined ? "Say again what it should do" : "What it should do");
  label.htmlFor = text.id;
  const said = el("p", "x-make-said is-error");
  said.setAttribute("role", "status");
  const again = el("button", "c-btn primary", "Try again");
  again.type = "submit";
  const sync = () => { again.disabled = text.value.trim() === "" || act.with()?.ready === false; };
  text.addEventListener("input", () => {
    changes.set(m.id, text.value);
    said.textContent = "";
    sync();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (again.disabled) return;
    const same = m.request !== undefined && text.value.trim() === m.request;
    changes.delete(m.id);
    void send(again, said, same ? act.retry(m.id) : act.change(m.id, text.value));
  });
  sync();
  const acts = el("div", "acts");
  acts.append(again, agentLine(act));
  form.append(label, text, acts, said);
  return [top, form, removeRow(m, act)];
}

// ---- What it can reach, as an app's page in Community shows it

const PLACE_ICONS: Record<ReachPlace["id"], IconName> = { computer: "monitor", agents: "bot", people: "users", internet: "globe" };
export function placeRow(place: ReachPlace): HTMLElement {
  const r = el("li", place.asks.length === 0 ? "is-none" : "");
  const mark = el("span", "mark");
  mark.append(icon(PLACE_ICONS[place.id]));
  const body = el("div", "body");
  const h = el("h3", "", place.name);
  body.append(h);
  if (place.highest) {
    h.after(icon("triangle-alert", "ic is-risk"), el("span", "x-comm-hidden", "Highest risk"));
  }
  if (place.asks.length === 0) body.append(el("p", "line", place.none));
  else {
    const asks = el("ul");
    for (const ask of place.asks) {
      const a = el("li");
      a.append(el("span", "name", ask.label));
      // A web address is said in its label alone.
      if (ask.text !== `${ask.label}.`) a.append(el("span", "line", ask.text));
      asks.append(a);
    }
    body.append(asks);
  }
  r.append(mark, body);
  return r;
}
