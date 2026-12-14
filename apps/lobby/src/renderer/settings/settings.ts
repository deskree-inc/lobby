// The settings page: a sidebar on the left (General, Agents, Microapps, Privacy, Updates) and the
// chosen section on the right. Every word that came from outside Lobby (a status reason, the plan, a microapp's name,
// a path) is put on the page as text, never as markup. Nothing here decides anything: each change is a call the main
// process checks. The parts with no backend yet show the sample values in samples.ts and change only this page; Shared
// sessions' settings are real (Task 100), and so is joining a session with an invitation (Task 101).
import type { LauncherStatus } from "../../main/launcher";
import type { Catalog as CommunityList } from "../../main/microapps/catalog";
import { directWords } from "../../main/microapps/words";
import type { RelayCheck } from "../../main/sessions/relay-check";
import type { PendingInvitationRead } from "../../main/settings/sessions";
import type { HarnessStatus, InvitationRead, SharedSessionEntry, SharedSessionSettings } from "../../shared/types";
import { iconSvg, type IconName } from "../../shared/icons";
import { COMMUNITY_REPO } from "../../shared/community";
import { from, microappPages, ONE_LINE, OWN_CONTROLS, OWN_CONTROLS_DETAIL, TAGS, type Microapp, type MicroappApi, type Staged, type Weight } from "./microapp-page";
import { SAMPLES, type SampleHarness, type StartAs } from "./samples";

type Theme = "system" | "light" | "dark";
interface General { openAtLogin: boolean; menuBar: boolean; sound: boolean; dockBadge: boolean; theme: Theme; githubLogin: boolean }
type SharedPatch = { relay?: string; accessKey?: string; relayOnly?: boolean; discovery?: string; name?: string };
// What a join gives back: joined, the review of a microapp the person lacks, or why not (src/main/settings/sessions.ts),
// with what the pending invitation says now when another link replaced the one shown.
type JoinAnswer = { ok: true } | { review: Staged } | { ok: false; reason: string; pending?: PendingInvitationRead };
type SeenNotice = { sawAddressNotice: true } | undefined;
interface SettingsApi extends MicroappApi {
  harnessStatus(): Promise<HarnessStatus[]>;
  onHarnessStatus(cb: (all: HarnessStatus[]) => void): () => void;
  harnessPlan(id: string): Promise<string>;
  harnessConnect(id: string): Promise<HarnessStatus>;
  harnessDisconnect(id: string): Promise<HarnessStatus>;
  taskModel(): Promise<string>;
  setTaskModel(model: string): Promise<void>;
  openedDays(): Promise<{ last14: number }>;
  general(): Promise<General>;
  launcherStatus(): Promise<LauncherStatus>;
  installLauncher(): Promise<LauncherStatus>;
  removeLauncher(): Promise<LauncherStatus>;
  setGeneral(patch: Partial<General>): Promise<{ ok: true; settings: General } | { ok: false; reason: string }>;
  privacy: {
    clearSessions(): Promise<void>;
    clearOpens(): Promise<void>;
    backups(): Promise<{ path: string; savedAt: number }[]>;
    showBackups(): Promise<void>;
    showFolder(): Promise<void>;
  };
  chooseFolderToImport(): Promise<Staged | null>;
  importDroppedFolder(file: File): Promise<Staged>;
  importGit(url: string, subfolder?: string): Promise<Staged>;
  community(): Promise<CommunityList>;
  startDraft(description: string): Promise<{ ok: true; draft: string } | { ok: false; reason: string }>;
  stageDraft(draft: string): Promise<Staged>;
  sessions: {
    list(): Promise<SharedSessionEntry[]>; leave(microapp: string): Promise<void>; checkRelay(): Promise<RelayCheck>;
    settings(): Promise<SharedSessionSettings>;
    setSettings(patch: SharedPatch): Promise<{ ok: true } | { ok: false; reason: string }>;
    readInvitation(text: string): Promise<InvitationRead>;
    pendingInvitation(): Promise<PendingInvitationRead | undefined>;
    join(text: string, name: string, opts: SeenNotice): Promise<JoinAnswer>;
    joinPending(name: string, token: string, opts: SeenNotice): Promise<JoinAnswer>;
  };
  onMicroappsChange(cb: () => void): () => void;
  chrome(): Promise<{ barHeight: number; inset: number; fullScreen: boolean }>;
  onFullScreen(cb: (full: boolean) => void): () => void;
  ready(): void;
  tabs(): Promise<{ id: string; name: string; split?: "left" | "right" }[]>;
  onTabs(cb: () => void): () => void;
  openTab(id: string): void;
  closeTab(id: string): void;
  separate(id: string): void;
  onShown(cb: () => void): () => void;
  onJoinStep(cb: () => void): () => void;
  onCommunityAdd(cb: (path: string) => void): () => void;
  close(): void;
}

const api = (window as unknown as { lobbySettings: SettingsApi }).lobbySettings;
const root = document.documentElement;
const side = document.querySelector<HTMLElement>(".s-side")!;
const content = document.querySelector<HTMLElement>(".s-content")!;

const HARNESS_NAMES: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor" };
const HARNESS_LOGOS: Record<string, string> = { "claude-code": "CC", codex: "CX", cursor: "CU" };
// The theme as the Theme row names it, and the value each is saved as.
const THEMES = { System: "system", Light: "light", Dark: "dark" } as const satisfies Record<string, Theme>;
type ThemeName = keyof typeof THEMES;
// Claude Code's models as the menu names them, and the id each is saved as.
const CLAUDE_MODELS: Record<string, string> = { Sonnet: "sonnet", Opus: "opus", Haiku: "haiku" };
const TASK_HARNESS = "Claude Code"; // the one agent tasks really run on; the others in the menu are samples
// A confirm button ignores a click this soon after it appears: a click meant for something else lands on nothing.
const SETTLE_MS = 400;
// The line the launcher's note ends with when its folder is not on the PATH, shown in a block of its own.
const PROFILE_LINE = 'export PATH="$HOME/.local/bin:$PATH"';
// How often the sessions open now are read again, only while Shared sessions is on screen. list() reads Lobby's own
// state and contacts no relay.
const LIST_MS = 1_000;

type Page = "general" | "agents" | "microapps" | "relay" | "shared" | "privacy" | "updates";
type Section = { kind: Page } | { kind: "microapp"; id: string } | { kind: "join" };
// Settings opens on General, or on Microapps when Home's add menu asked for it: #microapps, or #add-folder, #add-git and
// #add-community with that way's dialog open. It opens on Shared sessions at #shared, which nothing in Lobby sets while that section is
// out of the sidebar, and on the join step at #join, which a lobby: link opens (Task 101).
const ADD_FROM_HASH = location.hash === "#add-folder" ? "folder" : location.hash === "#add-git" ? "git"
  : location.hash === "#add-community" ? "community" : undefined;
// #community:<folder> opens the review of that folder of Lobby's public microapps repository, from Install in the
// Community tab (ADR 0055).
const COMMUNITY_FROM_HASH = communityFolder(/^#community:(.+)$/.exec(location.hash)?.[1]);
// #microapp:<id> opens on that microapp's own page, from its permission ask's Open settings.
const MICROAPP_FROM_HASH = /^#microapp:([a-z0-9][a-z0-9-]{0,39})$/.exec(location.hash)?.[1];
let section: Section = MICROAPP_FROM_HASH !== undefined ? { kind: "microapp", id: MICROAPP_FROM_HASH }
  : location.hash === "#join" ? { kind: "join" }
  : { kind: location.hash === "#microapps" || ADD_FROM_HASH !== undefined || COMMUNITY_FROM_HASH !== undefined ? "microapps"
    : location.hash === "#shared" ? "shared" : "general" };
let harnesses: HarnessStatus[] = [];
let model = "";
let microapps: Microapp[] = [];
let microappsRead = false;   // until the list is first read, a microapp's page from the address waits for it
let opened: number | undefined;
// The general settings as last saved, or undefined when they could not be read.
let general: General | undefined;
// The lobby command as the launcher last reported it, or undefined when it could not be read.
let launcher: LauncherStatus | undefined;
// The agent settings backups that exist, once known.
let backups: { path: string; savedAt: number }[] | undefined;
// A refusal or failure to show beside the row it belongs to, until the next change.
let problem: { at: string; text: string } | undefined;
// Which of the Agents page's menus is open: Agent, or Model and effort.
let picking: "agent" | "model" | undefined;
// The relay's last check in this page's life, "checking" while one runs. Nothing checks until the person clicks.
let relayCheck: RelayCheck | "checking" | undefined;
// The sessions open now as list() last gave them, which one's End is asking, and the timer that reads them again.
let openNow: SharedSessionEntry[] = [];
let ending: string | undefined;
let listTimer: ReturnType<typeof setInterval> | undefined;
let listing = false;
// The shared-session settings as last saved, or undefined when they could not be read. They never hold the access key.
let shared: SharedSessionSettings | undefined;
// What the person typed in a session text field and has not saved, with the reason it was refused, if it was.
let drafts: Partial<Record<SharedField, { text: string; reason?: string }>> = {};
// The access key being typed, only while its line is open.
let newKey: string | undefined;
// True while Shared sessions is drawn, until the redraw is done: a blur it causes is not the person's.
let drawingShared = false;
// Whether a pointer is pressed. A blur from pressing something else saves only once that press has made its click: the
// redraw after a save would otherwise take the pressed control away first.
let pressing = false;
// The drafts this page started, newest first, by the name startDraft gave, and the one whose Review… is waiting. Kept in
// this page's memory only: nothing lists drafts.
let drafted: string[] = [];
let reviewing: string | undefined;
// The sample values, as this page has changed them. A copy, so samples.ts stays as written.
const mock = structuredClone(SAMPLES);
// The model chosen for each sample agent; Claude Code's is the saved one, in `model`.
const sampleModels: Record<string, string> = {};

// ---- building blocks ----

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Lobby's own icons (src/shared/icons.ts). Constant markup: nothing from outside Lobby ever goes into it.
function icon(name: IconName, cls = "ic"): SVGSVGElement {
  const template = document.createElement("template");
  template.innerHTML = iconSvg(name, cls);
  return template.content.firstElementChild as SVGSVGElement;
}

const CHEVRON_DOWN: IconName = "chevron-down";
const TICK: IconName = "check";

function button(text: string, cls: string, key: string, onClick: (event: MouseEvent) => void): HTMLButtonElement {
  const b = el("button", `c-btn ${cls}`.trim(), text);
  b.type = "button";
  b.dataset.key = key;
  b.addEventListener("click", onClick);
  return b;
}

// A button with no backend yet: it is there to be seen, and does nothing.
function inert(text: string, cls: string, key: string, disabled = false): HTMLButtonElement {
  const b = button(text, cls, key, () => undefined);
  b.disabled = disabled;
  return b;
}

function toggle(label: string, on: boolean, key: string, onChange: (on: boolean) => void, disabled = false): HTMLButtonElement {
  const b = el("button", `c-switch${on ? " on" : ""}`);
  b.type = "button";
  b.setAttribute("role", "switch");
  b.setAttribute("aria-checked", String(on));
  b.setAttribute("aria-label", label);
  b.dataset.key = key;
  b.disabled = disabled;
  b.addEventListener("click", () => onChange(!on));
  return b;
}

// A switch over a sample value: it changes the value on this page and draws again.
function sampleToggle(label: string, on: boolean, key: string, set: (on: boolean) => void): HTMLButtonElement {
  return toggle(label, on, key, (next) => {
    set(next);
    render();
  });
}

// Choosing with Enter or Space, as a button does, for an element that is not one.
function activates(node: HTMLElement, go: () => void): void {
  node.addEventListener("click", go);
  node.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      go();
    }
  });
}

function segmented<T extends string>(label: string, options: readonly T[], value: T, key: string, choose: (v: T) => void): HTMLElement {
  const seg = el("div", "c-seg");
  seg.setAttribute("role", "radiogroup");
  seg.setAttribute("aria-label", label);
  for (const option of options) {
    const s = el("span", option === value ? "on" : undefined, option);
    s.setAttribute("role", "radio");
    s.setAttribute("aria-checked", String(option === value));
    s.tabIndex = 0;
    s.dataset.key = `${key}:${option}`;
    activates(s, () => {
      choose(option);
      render();
    });
    seg.append(s);
  }
  return seg;
}

function row(label: string | Node, detail?: string | Node, ...acts: Node[]): HTMLDivElement {
  const r = el("div", "x-set");
  const grow = el("div", "grow");
  const l = el("div", "l");
  l.append(label);
  grow.append(l);
  if (detail !== undefined) {
    const d = el("div", "d");
    d.append(detail);
    grow.append(d);
  }
  r.append(grow);
  if (acts.length > 0) {
    const a = el("div", "acts");
    a.append(...acts);
    r.append(a);
  }
  return r;
}

// A permission's title: the strongest one (running programs) carries a muted warning icon after its label.
function permissionTitle(label: string, weight: Weight): string | HTMLElement {
  if (weight !== "strongest") return label;
  const t = el("span", "s-perm-title");
  const warn = icon("triangle-alert");
  warn.setAttribute("aria-label", "Highest risk");
  warn.setAttribute("role", "img");
  t.append(label, warn);
  return t;
}

// Decision 7: shared sessions together with acting tasks or commands. Turning on the switch that completes the pair asks
// first, with the warning's words; turning either off, or on while the pair is already incomplete, does not.
const ACTING = ["agent-act", "commands"];
function completesMix(isOn: (key: string) => boolean, key: string): boolean {
  if (key !== "shared-sessions" && !ACTING.includes(key)) return false;
  const after = (k: string) => k === key || isOn(k);
  return after("shared-sessions") && ACTING.some(after);
}

// A small dialog over settings (and over the add dialog) that asks before a switch goes on, an app comes off, an agent
// connects or a Privacy record is cleared. Escape and Cancel say no.
const confirmDialog = el("dialog", "c-modal s-dialog s-confirm");
confirmDialog.setAttribute("aria-labelledby", "s-confirm-title");
document.body.append(confirmDialog);
confirmDialog.addEventListener("cancel", (event) => event.preventDefault());
let answerConfirm: ((yes: boolean) => void) | undefined;
function confirmTurnOn(label: string, warning: string): Promise<boolean> {
  return confirmAsk(`Turn on “${label}”?`, warning, "Turn on", "primary");
}
function confirmAsk(question: string, detail: string, yesText: string, yesCls: string, more?: Node): Promise<boolean> {
  answerConfirm?.(false);
  return new Promise((resolve) => {
    const done = (yes: boolean) => {
      answerConfirm = undefined;
      confirmDialog.close();
      confirmDialog.replaceChildren();
      resolve(yes);
    };
    answerConfirm = done;
    const title = el("h3", undefined, question);
    title.id = "s-confirm-title";
    const text = el("div");
    text.append(title, el("p", "s-dialog-desc", detail));
    if (more !== undefined) text.append(more);
    const shownAt = performance.now();
    const yes = button(yesText, `${yesCls} s-wide`, "confirm:yes", (event) => {
      if (event.timeStamp - shownAt >= SETTLE_MS) done(true);
    });
    confirmDialog.replaceChildren(text, actions(button("Cancel", "", "confirm:no", () => done(false)), yes));
    confirmDialog.showModal();
    // (focused, so Enter and Tab start from it, but with no ring till a key is pressed)
    yes.focus({ focusVisible: false });
  });
}

// A label made of several pieces: a name, then a status or a badge beside it.
function words(...parts: (string | Node | undefined)[]): DocumentFragment {
  const f = document.createDocumentFragment();
  parts.filter((p) => p !== undefined).forEach((p, i) => {
    if (i > 0) f.append(" ");
    f.append(p!);
  });
  return f;
}

function status(word: string, cls: string): HTMLElement {
  const s = el("span", `s-status ${cls}`.trim());
  s.append(el("span", "c-dot"), word);
  return s;
}

// An agent's name, and its status 16px after it when it has one.
function agentName(name: string, word: string, cls: string): DocumentFragment {
  const f = document.createDocumentFragment();
  f.append(name);
  if (word !== "") f.append(status(word, `${cls} s-agent-status`));
  return f;
}

function logo(text: string): HTMLElement {
  return el("span", "s-logo", text);
}

// A microapp's own icon, as Home shows it, or its initials when it names none or the icon doesn't load.
function appLogo(name: string, src: string | undefined): HTMLElement {
  const tile = logo(initials(name));
  if (src === undefined) return tile;
  const img = el("img");
  img.alt = "";
  img.src = src;
  img.addEventListener("error", () => tile.replaceChildren(initials(name)));
  tile.replaceChildren(img);
  return tile;
}

// A command as a shell would read it: an argument with a space or a quote in it is single-quoted, so the reader
// sees where each one ends.
function commandLine(argv: string[]): string {
  return argv.map((arg) => /^[\w@%+=:,./-]+$/u.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
}

// A list with nothing in it: one centred, muted line.
function emptyRow(text: string): HTMLDivElement {
  return el("div", "x-set s-none", text);
}

function group(title: string | undefined, ...rows: Node[]): HTMLElement {
  const g = el("section", "s-group");
  if (title !== undefined) g.append(el("div", "c-sh normal", title));
  const list = el("div", "x-setlist");
  list.append(...rows);
  g.append(list);
  return g;
}

function heading(title: string, lead?: string): Node[] {
  const out: Node[] = [el("h1", undefined, title)];
  if (lead !== undefined) out.push(el("p", "s-lead", lead));
  return out;
}

function problemFor(at: string): Node | undefined {
  return problem?.at === at ? el("div", "d s-error", problem.text) : undefined;
}

function messageOf(error: unknown): string {
  const text = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "";
  return text || "Lobby could not do that. Try again.";
}

async function attempt(at: string, fn: () => Promise<unknown>): Promise<void> {
  problem = undefined;
  try {
    await fn();
  } catch (error) {
    problem = { at, text: messageOf(error) };
  }
  render();
}

function ago(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

// ---- the sidebar ----

const PAGES: { kind: Page; name: string; icon: IconName }[] = [
  { kind: "general", name: "General", icon: "sliders-horizontal" },
  { kind: "agents", name: "Agents", icon: "square-terminal" },
  { kind: "microapps", name: "Microapps", icon: "layout-grid" },
  // The relay's settings, a page of their own (ADR 0055).
  { kind: "relay", name: "Relay", icon: "users" },
  // Shared sessions is hidden until they are built (the product owner, 2026-12-04). Its settings (Task 100), Relay line
  // and Open now list (Task 115) and its join page (Task 101) are real. renderShared stays, to show again with its final
  // name: { kind: "shared", name: …, icon: "users" }.
  { kind: "privacy", name: "Privacy", icon: "lock" },
  { kind: "updates", name: "Updates", icon: "arrow-down-to-line" },
];

function renderSide(): void {
  const here: Page = section.kind === "microapp" ? "microapps" : section.kind === "join" ? "shared" : section.kind;
  side.replaceChildren(...PAGES.map((p) => {
    const current = p.kind === here;
    const b = el("button", `c-row${current ? " on" : ""}`);
    b.type = "button";
    b.dataset.key = `side:${p.kind}`;
    if (current) b.setAttribute("aria-current", "page");
    b.append(icon(p.icon), el("span", "grow", p.name));
    b.addEventListener("click", () => show({ kind: p.kind }));
    return b;
  }));
}

// ---- General ----

// One change, saved by the main process. The controls show only what it saved: a refusal or a failed call draws them
// again as they were.
function changeGeneral(patch: Partial<General>): void {
  void api.setGeneral(patch).then((answer) => {
    if (answer.ok) general = answer.settings;
  }, () => undefined).finally(render);
}

// A switch over a saved general setting, unusable while the settings could not be read.
function generalToggle(label: string, key: string, name: "openAtLogin" | "menuBar" | "sound" | "dockBadge" | "githubLogin"): HTMLButtonElement {
  return toggle(label, general?.[name] ?? false, key, (on) => changeGeneral({ [name]: on }), general === undefined);
}

// The launcher's note: its sentence, then the profile line it ends with as code. Any other note is all text.
function launcherNote(note: string): HTMLElement {
  const n = el("div", "s-note");
  if (note.endsWith(PROFILE_LINE)) n.append(note.slice(0, -PROFILE_LINE.length).trim(), el("pre", "c-code", PROFILE_LINE));
  else n.textContent = note;
  return n;
}

// The lobby command row, drawn from what the launcher last reported. Its path is shown from ~ as the mockup has it, so
// no more of the home folder is on the page. A note when installed can only be the PATH note; when not installed, only
// the one about a lobby Lobby did not write.
function commandRow(): HTMLDivElement {
  const at = "lobby-command";
  const s = launcher;
  const label = "Command-line tool";
  const act = (call: () => Promise<LauncherStatus>) => () => void attempt(at, async () => {
    launcher = await call();
  });
  const detail = document.createDocumentFragment();
  let r: HTMLDivElement;
  if (s?.installed === true) {
    detail.append(el("span", "s-mono", s.path.endsWith("/.local/bin/lobby") ? "~/.local/bin/lobby" : s.path));
    if (s.note !== undefined) detail.append(launcherNote(s.note));
    r = row(words(label, status("Installed", "on")), detail, button("Remove", "ghost", at, act(() => api.removeLauncher())));
    if (s.note !== undefined) r.classList.add("top");
  } else {
    detail.append("Adds the lobby command, to make and check microapps from Terminal.");
    if (s?.note !== undefined) detail.append(el("div", "s-error", s.note));
    const install = button("Install", "", at, act(() => api.installLauncher()));
    install.disabled = s === undefined;
    r = row(label, detail, install);
  }
  const failed = problemFor(at);
  if (failed) r.querySelector(".grow")!.append(failed);
  return r;
}

function renderGeneral(): Node[] {
  const theme = (Object.keys(THEMES) as ThemeName[]).find((name) => THEMES[name] === general?.theme);
  return [
    ...heading("General"),
    group("Startup",
      row("Open at login", undefined, generalToggle("Open at login", "open-at-login", "openAtLogin")),
      row("Keep in the menu bar", undefined, generalToggle("Keep in the menu bar", "menu-bar", "menuBar"))),
    group("Notifications",
      row("Play a sound", undefined, generalToggle("Play a sound", "sound", "sound")),
      row("Badge on the Dock icon", undefined, generalToggle("Badge on the Dock icon", "dock-badge", "dockBadge"))),
    group("Appearance",
      row("Theme", undefined, segmented<ThemeName>("Theme", ["System", "Light", "Dark"], theme as ThemeName, "theme",
        (t) => {
          if (THEMES[t] !== general?.theme) changeGeneral({ theme: THEMES[t] });
        }))),
    group("Terminal", commandRow()),
  ];
}

// ---- Agents ----

function statusOf(h: HarnessStatus): { word: string; cls: string; detail: string } {
  if (h.hooks === "receiving") {
    const when = h.lastHookEventAt === undefined ? "" : ` Last update ${ago(h.lastHookEventAt)}.`;
    return { word: "Connected", cls: "on", detail: when.trim() };
  }
  // Only "Connected" is shown, with a green dot, and once events arrive, when the last one came (the product owner,
  // 2026-12-04). An agent that isn't connected shows no status: its Connect button says it.
  if (h.hooks === "installed-silent") return { word: "Connected", cls: "on", detail: "" };
  return { word: "", cls: "", detail: "" };
}

function harnessRows(h: HarnessStatus): Node[] {
  const name = HARNESS_NAMES[h.id] ?? h.id;
  const state = statusOf(h);
  const acts: Node[] = [];
  const connected = h.hooks !== "not-installed";
  if (connected) {
    acts.push(button("Disconnect", "ghost s-agent-act", `disconnect:${h.id}`, () => {
      void attempt(`harness:${h.id}`, async () => {
        await api.harnessDisconnect(h.id);
        harnesses = await api.harnessStatus();
      });
    }));
  } else if (h.installed) {
    acts.push(button("Connect…", "s-agent-act", `connect:${h.id}`, () => {
      void attempt(`harness:${h.id}`, async () => {
        const plan = await api.harnessPlan(h.id);
        if (!await confirmConnect(name, plan)) return;
        await api.harnessConnect(h.id);
        harnesses = await api.harnessStatus();
      });
    }));
  } else if (!h.installed) {
    acts.push(inert("Connect…", "s-agent-act", `connect:${h.id}`, true));
  }
  const r = row(agentName(name, state.word, state.cls), state.detail === "" ? undefined : state.detail, ...acts);
  r.dataset.harness = h.id;
  r.prepend(logo(HARNESS_LOGOS[h.id] ?? initials(name)));
  const reason = h.reason === undefined ? undefined : el("div", "d s-error", h.reason);
  const failed = problemFor(`harness:${h.id}`);
  for (const extra of [reason, failed]) if (extra) r.querySelector(".grow")!.append(extra);
  return [r];
}

// What connecting does, in a dialog over the page so the row never moves: why, three plain facts, and the installer's
// exact plan behind "Exact changes". The plan's first line names the settings file.
function confirmConnect(name: string, plan: string): Promise<boolean> {
  const file = /\bin (\/.+):$/u.exec(plan.split("\n")[0] ?? "")?.[1]?.replace(/^\/(?:Users|home)\/[^/]+\//u, "~/");
  const facts = el("ul", "s-facts");
  const changes = el("li");
  changes.append("Adds hooks to ", file === undefined ? "its settings file" : el("code", "s-path", file));
  facts.append(changes, el("li", undefined, "Saves a copy of that file first"), el("li", undefined, "Keeps your other hooks and settings"));
  const exact = el("pre", "c-code s-plan", plan);
  exact.hidden = true;
  const toggle = el("button", "s-more");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "false");
  toggle.append("Exact changes", icon(CHEVRON_DOWN));
  toggle.addEventListener("click", () => {
    exact.hidden = !exact.hidden;
    toggle.setAttribute("aria-expanded", String(!exact.hidden));
  });
  const more = el("div", "s-connect");
  more.append(facts, toggle, exact);
  return confirmAsk(`Connect ${name}?`, `Apps can then see your ${name} sessions: each one's folder, title and status. Only apps you allow can see them.`, "Connect", "primary", more);
}

// A harness Lobby can't connect yet, as the mockup shows it. Its button does nothing.
function sampleHarnessRow(s: SampleHarness): Node {
  const action = inert(s.action, s.action === "Disconnect" ? "ghost s-agent-act" : "s-agent-act", `sample-harness:${s.id}`, s.disabled === true);
  const r = row(agentName(s.name, s.status, s.cls), s.detail || undefined, action);
  r.prepend(logo(s.logo));
  return r;
}

// The model the menu shows for the chosen agent: Claude Code's saved one by its menu name, or a sample agent's.
function modelName(): string {
  const agent = mock.agents.taskAgent;
  if (agent === TASK_HARNESS) return Object.keys(CLAUDE_MODELS).find((n) => CLAUDE_MODELS[n] === model) ?? model;
  return sampleModels[agent] ?? mock.agents.models[agent]?.[0] ?? "";
}

function chooseModel(name: string): void {
  const agent = mock.agents.taskAgent;
  if (agent !== TASK_HARNESS) {
    sampleModels[agent] = name;
    render();
    return;
  }
  const id = CLAUDE_MODELS[name]!;
  if (id === model) return;
  void attempt("model", async () => {
    await api.setTaskModel(id);
    model = await api.taskModel();
  });
}

const PICK_KEYS = { model: "pick", agent: "pick-agent" } as const;

function closePick(): void {
  const was = picking;
  picking = undefined;
  render();
  if (was !== undefined) document.querySelector<HTMLElement>(`[data-key="${PICK_KEYS[was]}"]`)?.focus();
}

function menuItem(kind: "agent" | "model" | "effort", name: string, on: boolean, choose: () => void): HTMLButtonElement {
  const mi = el("button", `mi${on ? " on" : ""}`);
  mi.type = "button";
  mi.setAttribute("role", "menuitemradio");
  mi.setAttribute("aria-checked", String(on));
  mi.dataset.key = `${kind}:${kind === "model" ? (CLAUDE_MODELS[name] ?? name) : name}`;
  mi.append(on ? icon(TICK) : el("span", "s-tick-space"), el("span", undefined, name));
  mi.addEventListener("click", choose);
  return mi;
}

// A button that opens a menu of choices above it; a click elsewhere or Escape puts it away.
function picker(which: "agent" | "model", label: string, text: string, items: () => Node[]): HTMLElement {
  const wrap = el("div", "s-pick");
  const open = picking === which;
  const b = el("button", `c-selector outline${open ? " on" : ""}`);
  b.type = "button";
  b.dataset.key = PICK_KEYS[which];
  b.setAttribute("aria-haspopup", "menu");
  b.setAttribute("aria-expanded", String(open));
  b.setAttribute("aria-label", label);
  b.append(el("span", undefined, text), icon(CHEVRON_DOWN, "ic chev"));
  b.addEventListener("click", (event) => {
    event.stopPropagation();
    picking = open ? undefined : which;
    render();
    if (picking !== undefined) document.querySelector<HTMLElement>(".s-pick .mi.on")?.focus();
  });
  wrap.append(b);
  if (open) {
    const menu = el("div", "c-menu");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", label);
    menu.append(...items());
    menu.addEventListener("click", (event) => event.stopPropagation());
    menu.addEventListener("keydown", (event) => {
      const all = [...menu.querySelectorAll<HTMLElement>(".mi")];
      const at = all.indexOf(document.activeElement as HTMLElement);
      const moves: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 };
      const to = moves[event.key];
      if (to === undefined) return;
      event.preventDefault();
      all[(to + all.length) % all.length]?.focus();
    });
    wrap.append(menu);
  }
  return wrap;
}

function pickRow(): Node {
  const current = modelName();
  const r = row("Model and effort", undefined, picker("model", "Model and effort", `${current} · ${mock.agents.effort}`, () => [
    el("div", "mh", "Model"),
    ...(mock.agents.models[mock.agents.taskAgent] ?? []).map((name) => menuItem("model", name, name === current, () => chooseModel(name))),
    el("hr"),
    el("div", "mh", "Effort"),
    ...mock.agents.efforts.map((e) => menuItem("effort", e, e === mock.agents.effort, () => {
      mock.agents.effort = e;
      closePick();
    })),
  ]));
  const failed = problemFor("model");
  if (failed) r.querySelector(".grow")!.append(failed);
  return r;
}

function agentPicker(): HTMLElement {
  const a = mock.agents;
  return picker("agent", "Agent", a.taskAgent, () => a.taskAgents.map((name) => menuItem("agent", name, name === a.taskAgent, () => {
    a.taskAgent = name;
    closePick();
  })));
}

function renderAgents(): Node[] {
  const a = mock.agents;
  return [
    ...heading("Agents"),
    group("Connected agents", ...harnesses.flatMap(harnessRows),
      ...a.harnesses.filter((x) => !harnesses.some((h) => h.id === x.id)).map(sampleHarnessRow)),
    group("Agents that can control Lobby", ...a.operators.map((o) =>
      row(o.name, undefined, sampleToggle(o.name, o.on, `operate:${o.key}`, (on) => (o.on = on))))),
    group("Tasks started in Lobby",
      row("Agent", undefined, agentPicker()),
      pickRow(),
      row("New tasks start as", undefined,
        segmented<StartAs>("New tasks start as", ["Read-only", "Can change files"], a.startAs, "start-as", (v) => (a.startAs = v)))),
  ];
}

// ---- Microapps ----

// Two letters for a microapp's tile: its first two words' first letters, or its first two letters.
function initials(name: string): string {
  const first = name.trim().split(/\s+/).map((w) => Array.from(w)[0] ?? "").join("");
  const letters = Array.from(first);
  if (letters.length < 2) letters.push(Array.from(name.trim())[1] ?? "");
  return letters.slice(0, 2).join("").toUpperCase() || "?";
}

// The ways to add one, above the installed list (the product owner, 2026-12-07). Each opens the add dialog on its
// step: a folder, a git address, a description for your agent (Task 67), or the community apps list (ADR 0054).
function addWays(): HTMLElement {
  const ways = el("div", "s-ways");
  ways.setAttribute("role", "group");
  ways.setAttribute("aria-label", "Add a microapp");
  const way = (key: string, ic: IconName, title: string, go?: () => void) => {
    const b = el("button", "x-src s-way");
    b.type = "button";
    b.dataset.key = `add:${key}`;
    const top = el("div", "top");
    top.append(icon(ic));
    if (go === undefined) top.append(el("span", "s-badge", "Coming soon"));
    b.append(top, el("div", "t", title));
    if (go === undefined) b.setAttribute("aria-disabled", "true");
    else b.addEventListener("click", go);
    return b;
  };
  ways.append(
    way("folder", "folder", "From a folder", () => openAdd("folder")),
    way("git", "git-branch", "From git", () => openAdd("git")),
    way("agent", "sparkle", "With your agent", () => openAdd("make")),
    way("community", "users", "Community apps", () => openAdd("community")),
  );
  return ways;
}

// One row for each draft this page started. Its task may still be running: Review… then shows stageDraft's refusal.
function draftGroup(): HTMLElement | undefined {
  if (drafted.length === 0) return undefined;
  return group("Drafts", ...drafted.map((draft) => {
    const at = `draft:${draft}`;
    const review = button("Review…", "", `draft:review:${draft}`, () => reviewDraft(draft));
    review.disabled = reviewing === draft;
    const r = row("New microapp", `Your agent writes it in drafts/${draft}. Review it once it has finished.`, review);
    const failed = problemFor(at);
    if (failed) r.querySelector(".grow")!.append(failed);
    return r;
  }));
}

// Stages the draft for the add dialog's review. A refusal (its task still runs) is discarded at once and shown under the
// row; an answer that comes after the person left Microapps or opened the dialog is discarded.
function reviewDraft(draft: string): void {
  if (reviewing !== undefined || adding !== undefined) return;
  reviewing = draft;
  problem = undefined;
  render();
  const at = `draft:${draft}`;
  void attempt(at, async () => {
    let result: Staged;
    try {
      result = await api.stageDraft(draft);
    } finally {
      reviewing = undefined;
    }
    if (result.refusal !== undefined || adding !== undefined || section.kind !== "microapps") {
      void api.discardImport(result.token).catch(() => undefined);
      if (result.refusal !== undefined) throw new Error(result.refusal);
      return;
    }
    adding = { step: "review", from: "draft", draft, staged: result, busy: false,
      on: new Set(result.asks.filter((x) => x.startOn).map((x) => x.key)) };
  }).then(() => {
    // The button was disabled while it waited, which lost the focus: it goes back to it, unless the review opened.
    if (adding === undefined) document.querySelector<HTMLElement>(`[data-key="${CSS.escape(`draft:review:${draft}`)}"]`)?.focus();
  });
}

const microappPage = microappPages({
  api, microapps: () => microapps, reload: loadMicroapps,
  render, show, attempt, problemFor, settleMs: SETTLE_MS, el, icon, button, toggle, row, group, heading, emptyRow, activates, logo, appLogo, spinner,
  initials, commandLine, permissionTitle, completesMix, confirmAsk, confirmTurnOn, addWays, draftGroup, generalToggle,
});

// ---- Adding a microapp: a dialog over settings ----

// The dialog's step: choosing a folder, typing a git address, describing a microapp for your agent, or the review a
// folder, an address or a draft leads to. A draft's review carries the draft's name. Drawn again on each render.
type Adding =
  | { step: "folder"; busy: boolean; over: boolean; error?: string }
  | { step: "git"; url: string; subfolder: string; busy: boolean; error?: string }
  | { step: "make"; text: string; busy: boolean; error?: string }
  // The list is read when the step opens; `picked` is the folder being fetched, `failed` the one whose fetch was refused.
  | { step: "community"; list?: CommunityList; picked?: string; failed?: string; busy: boolean; error?: string }
  | { step: "review"; from: "folder" | "git" | "draft" | "community"; draft?: string; staged: Staged; on: Set<string>; busy: boolean; error?: string;
      list?: Extract<Adding, { step: "community" }> };
let adding: Adding | undefined;
const dialog = el("dialog", "c-modal s-dialog");
dialog.setAttribute("aria-labelledby", "s-dialog-title");
document.body.append(dialog);
// Escape is the page's (see the keydown handler below), so the dialog's own cancel never closes it behind our back.
dialog.addEventListener("cancel", (event) => event.preventDefault());

// Constant markup: a spinner for a button that is waiting.
function spinner(): SVGSVGElement {
  const template = document.createElement("template");
  template.innerHTML = '<svg class="c-spin" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M8 1.75a6.25 6.25 0 106.25 6.25"/></svg>';
  return template.content.firstElementChild as SVGSVGElement;
}

function openAdd(way: "folder" | "git" | "make" | "community", draw = true): void {
  adding = way === "folder" ? { step: "folder", busy: false, over: false }
    : way === "git" ? { step: "git", url: "", subfolder: "", busy: false }
    : way === "make" ? { step: "make", text: "", busy: false } : { step: "community", busy: false };
  if (adding.step === "community") void loadCommunity(adding);
  if (draw) render();
}

// A folder of the community repository named by the Community tab, as plain as git.ts asks, or undefined.
function communityFolder(path: string | undefined): string | undefined {
  if (path === undefined || path.length > 200 || !/^[A-Za-z0-9._/-]+$/.test(path)) return undefined;
  return path.split("/").every((name) => name !== "" && name !== "." && name !== "..") ? path : undefined;
}

// Install in the Community tab: the community step, with that folder fetched at once into its review. The list loads
// behind it, so a refusal lands beside the right row.
function addFromCommunity(path: string): void {
  if (adding?.busy === true) return;
  if (adding?.step === "review") void api.discardImport(adding.staged.token).catch(() => undefined);
  section = { kind: "microapps" };
  openAdd("community", false);
  if (adding?.step !== "community") return;
  adding.picked = path;
  void stageWith("community", () => api.importGit(COMMUNITY_REPO, path));
}

function closeAdd(): void {
  if (adding?.step === "review") void api.discardImport(adding.staged.token).catch(() => undefined);
  adding = undefined;
  render();
}

// What staging gave: a review, or, when it cannot be added, the reason back on the step it came from, so the person
// can try another folder or address without leaving the dialog.
// `a` is the step that started it: a dialog closed and opened again meanwhile is a new step, and the old result is not
// its own.
function staged(a: Extract<Adding, { step: "folder" | "git" | "community" }>, result: Staged | null): void {
  // Closed while it was staging, or refused: nobody will review it, so its copy goes.
  if (result !== null && (adding !== a || result.refusal !== undefined)) {
    void api.discardImport(result.token).catch(() => undefined);
  }
  if (adding !== a) return;
  if (result === null) {
    a.busy = false;
  } else if (result.refusal !== undefined) {
    a.busy = false;
    a.error = result.refusal;
    if (a.step === "community") a.failed = a.picked;
  } else {
    adding = { step: "review", from: a.step, staged: result, busy: false, ...(a.step === "community" ? { list: a } : {}),
      on: new Set(result.asks.filter((x) => x.startOn).map((x) => x.key)) };
  }
  render();
}

async function stageWith(from: "folder" | "git" | "community", fn: () => Promise<Staged | null>): Promise<void> {
  if (adding === undefined || adding.step !== from || adding.busy) return;
  const a = adding;
  a.busy = true;
  a.error = undefined;
  render();
  try {
    staged(a, await fn());
  } catch (error) {
    if (adding === a) {
      a.busy = false;
      a.error = messageOf(error);
      render();
    }
  }
}

const dropFolder = (file: File) => {
  if (adding === undefined) adding = { step: "folder", busy: false, over: false };
  if (adding.step !== "folder") return;
  adding.over = false;
  void stageWith("folder", () => api.importDroppedFolder(file));
};

function dialogTitle(title: string): HTMLElement {
  const h = el("h3", undefined, title);
  h.id = "s-dialog-title";
  return h;
}

// The design system's icon button, with its x: closes the dialog as Cancel does.
function closeButton(): HTMLButtonElement {
  const b = el("button", "c-ibtn s-dialog-x");
  b.type = "button";
  b.dataset.key = "add:x";
  b.setAttribute("aria-label", "Close");
  b.title = "Close";
  b.append(icon("x"));
  b.addEventListener("click", closeAdd);
  return b;
}

// The title with its description under it on the left, the close button on the right.
function dialogHead(title: string, description: string): HTMLElement {
  const text = el("div", "s-dialog-text");
  text.append(dialogTitle(title), el("p", "s-dialog-desc", description));
  const head = el("div", "s-dialog-head");
  head.append(text, closeButton());
  return head;
}

function actions(...buttons: Node[]): HTMLElement {
  const a = el("div", "actions");
  a.append(...buttons);
  return a;
}

function addFolder(a: Extract<Adding, { step: "folder" }>): Node[] {
  const failed = a.error !== undefined && !a.busy;
  const zone = el("div", `s-drop${a.over ? " is-over" : ""}`);
  zone.dataset.key = "add:drop";
  const choose = button("Choose folder…", "", "add:choose", () => void stageWith("folder", () => api.chooseFolderToImport()));
  if (a.busy) {
    choose.disabled = true;
    choose.replaceChildren(spinner(), "Reading the folder…");
  }
  // A folder that could not be read says why inside the zone, in red, above the way to try another.
  const line = el("div", "s-drop-t");
  if (failed) {
    const why = el("span", "s-drop-err", a.error);
    why.setAttribute("role", "alert");
    line.append(why, el("br"), "Drop another folder here, or");
  } else line.append("Drop a microapp folder here, or");
  zone.append(line, choose);
  zone.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (!a.over) {
      a.over = true;
      zone.classList.add("is-over");
    }
  });
  zone.addEventListener("dragleave", (event) => {
    if (zone.contains(event.relatedTarget as Node | null)) return;
    a.over = false;
    zone.classList.remove("is-over");
  });
  return [dialogHead("Add from a folder", "Pick a folder that has a lobby.json. You see what the app can do before you add it."), zone];
}

const subHelp = () => el("div", "c-help", "Only if the microapp isn't at the top of the repository.");

// The importer's words for a subfolder of the wrong shape (importer.ts and git.ts SUBFOLDER).
// main's words about the subfolder (git.ts SUBFOLDER and NO_MANIFEST_IN): they go under that field, not the address.
const SUBFOLDER_WORDS = ["Use folder names inside the repository, like apps/sketch.", "There's no lobby.json in that subfolder."];

// A design-system field: its label above the input, the label naming it, and anything under it.
function labelledField(id: string, label: string | Node, input: HTMLInputElement, ...below: Node[]): HTMLElement {
  const f = el("div", "c-field s-field");
  const l = el("label", "c-label");
  l.htmlFor = id;
  l.append(label);
  input.id = id;
  f.append(l, input, ...below);
  return f;
}

function addGit(a: Extract<Adding, { step: "git" }>): Node[] {
  const input = (key: string, value: string, placeholder: string, set: (v: string) => void) => {
    const i = el("input", "c-input");
    i.type = "text";
    i.value = value;
    i.placeholder = placeholder;
    i.spellcheck = false;
    i.autocomplete = "off";
    i.disabled = a.busy;
    i.dataset.key = key;
    i.addEventListener("input", () => {
      set(i.value);
      // Typing again clears the last error in place; a render would take the focus away.
      if (a.error === undefined) return;
      a.error = undefined;
      dialog.querySelectorAll(".is-error").forEach((e) => e.classList.remove("is-error"));
      // The subfolder's help comes back where its error was.
      dialog.querySelectorAll(".s-add-err").forEach((e) => e.parentElement?.querySelector("#s-add-sub") ? e.replaceWith(subHelp()) : e.remove());
    });
    i.addEventListener("keydown", (event) => {
      if (event.key === "Enter") fetch();
    });
    return i;
  };
  const fetch = () => {
    const url = a.url.trim();
    if (url === "") {
      a.error = "Type the repository's address.";
      render();
      return;
    }
    const sub = a.subfolder.trim();
    void stageWith("git", () => api.importGit(url, sub === "" ? undefined : sub));
  };
  // An error about the subfolder goes under the subfolder: the check of its shape, or no lobby.json in it.
  const sub = a.subfolder.trim();
  const onSub = a.error !== undefined && sub !== "" && SUBFOLDER_WORDS.includes(a.error);
  // The design system's error under a field: the help line in red, taking the help's place.
  const errorLine = () => el("div", "c-help err s-add-err", a.error!);

  const url = input("add:url", a.url, "https://github.com/someone/sketch", (v) => (a.url = v));
  const subInput = input("add:sub", a.subfolder, "apps/sketch", (v) => (a.subfolder = v));
  if (a.error !== undefined) (onSub ? subInput : url).classList.add("is-error");
  const urlField = labelledField("s-add-url", "Address", url);
  if (a.error !== undefined && !onSub) urlField.append(errorLine());
  const subLabel = document.createDocumentFragment();
  subLabel.append(el("span", undefined, "Subfolder"), el("span", "s-optional", "Optional"));
  const subField = labelledField("s-add-sub", subLabel, subInput, onSub ? errorLine() : subHelp());
  const go = button("Fetch", "primary s-wide", "add:fetch", fetch);
  if (a.busy) {
    go.disabled = true;
    go.replaceChildren(spinner(), "Fetching…");
  }
  return [dialogHead("Add from git", "Paste a public repository's address. You see what the app can do before you add it."), urlField, subField,
    actions(button("Cancel", "", "add:cancel", closeAdd), go)];
}

// Make it: a drafting task on your agent in a new draft folder. Started, the main process opens the task view over
// settings, and the draft gets its row; the row is added even when the dialog was closed meanwhile, as the task runs
// either way. A refusal stays on this step, under the field.
async function makeDraft(a: Extract<Adding, { step: "make" }>): Promise<void> {
  if (adding !== a || a.busy || a.text.trim() === "") return;
  a.busy = true;
  a.error = undefined;
  render();
  let answer: { ok: true; draft: string } | { ok: false; reason: string };
  try {
    answer = await api.startDraft(a.text);
  } catch (error) {
    answer = { ok: false, reason: messageOf(error) };
  }
  if (answer.ok) {
    drafted = [answer.draft, ...drafted.filter((d) => d !== answer.draft)];
    if (adding === a) adding = undefined;
    render();
    return;
  }
  if (adding !== a) return;
  a.busy = false;
  a.error = answer.reason;
  render();
  dialog.querySelector<HTMLElement>('[data-key="add:describe"]')?.focus();
}

// Laid out as the approved mockup's "Make one with my agent" (docs/mockups/stage-3.html, makeGroup): the field, then one
// line holding the note on the left and the buttons on the right.
function addMake(a: Extract<Adding, { step: "make" }>): Node[] {
  const field = el("div", "c-field s-field");
  const label = el("label", "c-label", "Describe the microapp");
  label.htmlFor = "s-add-describe";
  const text = el("textarea", `c-textarea${a.error !== undefined ? " is-error" : ""}`);
  text.id = "s-add-describe";
  text.rows = 3;
  text.value = a.text;
  text.placeholder = "What should it do?";
  text.disabled = a.busy;
  text.dataset.key = "add:describe";
  const go = button("Make it", "primary", "add:make", () => void makeDraft(a));
  go.disabled = a.busy || a.text.trim() === "";
  if (a.busy) go.replaceChildren(spinner(), "Starting…");
  text.addEventListener("input", () => {
    a.text = text.value;
    go.disabled = a.text.trim() === "";
    // Typing again clears the last error in place; a render would take the focus away.
    if (a.error === undefined) return;
    a.error = undefined;
    text.classList.remove("is-error");
    dialog.querySelector(".s-add-err")?.remove();
  });
  field.append(label, text);
  if (a.error !== undefined) {
    const why = el("div", "c-help err s-add-err", a.error);
    why.setAttribute("role", "alert");
    field.append(why);
  }
  const head = dialogHead("Make one with my agent", "Lobby gives your agent a new folder, the template and the guide, and it writes the microapp there.");
  const cancel = button("Cancel", "", "add:cancel", closeAdd);
  // While it starts, nothing closes the dialog: the draft's row would come with no dialog to say so.
  for (const b of [head.querySelector<HTMLButtonElement>(".s-dialog-x")!, cancel]) b.disabled = a.busy;
  const under = el("div", "s-under");
  under.append(el("div", "c-help", "Your own agent can also ask Lobby for a draft folder."), cancel, go);
  field.append(under);
  return [head, field];
}

// Community apps (ADR 0054): the microapps in Lobby's public repository, read by main each time the step opens. Add
// fetches that one folder as Add from git does, and opens the same review; nothing is granted before it.
async function loadCommunity(a: Extract<Adding, { step: "community" }>): Promise<void> {
  let list: CommunityList;
  try {
    list = await api.community();
  } catch (error) {
    list = { ok: false, reason: messageOf(error) };
  }
  if (adding !== a) return;
  a.list = list;
  render();
}

function addCommunity(a: Extract<Adding, { step: "community" }>): Node[] {
  const head = dialogHead("Community apps", "Microapps from Lobby's public repository. You see what each can do before you add it.");
  const cancel = actions(button("Cancel", "", "add:cancel", closeAdd));
  const list = a.list;
  if (list === undefined) {
    const wait = el("p", "s-dialog-desc s-community-wait");
    wait.append(spinner(), "Reading the list…");
    return [head, wait, cancel];
  }
  if (!list.ok) {
    const again = button("Try again", "", "add:community:again", () => {
      a.list = undefined;
      render();
      void loadCommunity(a);
    });
    return [head, el("p", "s-error", list.reason), actions(button("Cancel", "", "add:community:cancel", closeAdd), again)];
  }
  if (list.entries.length === 0) return [head, group(undefined, emptyRow("No community apps yet.")), cancel];
  const rows = list.entries.map((entry) => {
    const have = microapps.find((m) => m.id === entry.id);
    const go = button(have === undefined ? "Add" : "Update", "", `add:community:${entry.path}`, () => {
      a.picked = entry.path;
      a.failed = undefined;
      void stageWith("community", () => api.importGit(list.url, entry.path));
    });
    go.disabled = a.busy;
    if (a.busy && a.picked === entry.path) go.replaceChildren(spinner(), "Fetching…");
    const asks = entry.permissions === 0 ? "Needs no permissions" : `Asks for ${entry.permissions} ${entry.permissions === 1 ? "permission" : "permissions"}`;
    const detail = document.createDocumentFragment();
    if (entry.description !== "") detail.append(el("div", undefined, entry.description));
    detail.append(el("div", undefined, `Version ${entry.version} · ${asks}`));
    if (a.failed === entry.path && a.error !== undefined) detail.append(el("div", "c-help err", a.error));
    const r = row(entry.name, detail, go);
    r.prepend(appLogo(entry.name, undefined));
    return r;
  });
  return [head, group(undefined, ...rows), cancel];
}

// Where a git microapp under review came from, with the git icon. A folder's path is left out: the person just chose it.
function sourceLine(s: Staged): HTMLElement | undefined {
  if (s.source.kind !== "git" || s.source.url === undefined) return undefined;
  const text = `${s.source.url}${s.source.subfolder ? ` · ${s.source.subfolder}` : ""}`;
  const line = el("span", "s-review-src");
  line.title = text;
  line.append(icon("git-branch"), el("span", undefined, text));
  return line;
}

// A size as Finder writes it: 1000 bytes to a KB, a whole number of KB, one decimal of MB.
function sizeOf(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  // (decided on the rounded value, so 999,600 bytes reads 1.0 MB, not 1000 KB)
  if (Math.round(bytes / 1000) < 1000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / (1000 * 1000)).toFixed(1)} MB`;
}

function addReview(a: Extract<Adding, { step: "review" }>): Node[] {
  const s = a.staged;
  // The logo on top with the close button across from it, then the name, then its version and size, and a git address.
  const top = el("div", "s-dialog-head");
  const x = closeButton();
  top.append(appLogo(s.name, s.hasIcon ? `/_review-icon/${encodeURIComponent(s.token)}` : undefined), x);
  const head = el("div", "s-review-head");
  head.append(top, dialogTitle(s.name), el("div", "s-review-meta", s.bytes === undefined ? s.version : `${s.version} · ${sizeOf(s.bytes)}`));
  const from = sourceLine(s);
  if (from !== undefined) head.append(from);
  const out: Node[] = [head];
  const close = button("Cancel", "", "add:cancel", closeAdd);
  const mixed = s.findings.find((f) => f.code === "sessions-with-acting")?.message;
  const rows = s.asks.length === 0 ? [emptyRow("Needs no permissions")] : s.asks.map((ask) => {
    const on = a.on.has(ask.key);
    const key = `add:switch:${ask.key}`;
    const label = ask.label;
    const flip = (next: boolean) => {
      if (next) a.on.add(ask.key);
      else a.on.delete(ask.key);
      render();
    };
    const set = (next: boolean) => {
      if (next && mixed !== undefined && completesMix((k) => a.on.has(k), ask.key)) {
        void confirmTurnOn(label, mixed).then((yes) => yes && flip(true));
      } else flip(next);
    };
    if (ONE_LINE(ask.key)) return row(label, undefined, toggle(label, on, key, set, a.busy));
    return row(permissionTitle(label, ask.weight), ask.text, toggle(label, on, key, set, a.busy));
  });
  if (s.ownSessionControls) rows.push(row(OWN_CONTROLS, OWN_CONTROLS_DETAIL));
  out.push(group("Permissions", ...rows));
  // The check's other notes (build files, unknown fields) are for the app's author: `lobby check` shows them, the review doesn't.
  if (a.error !== undefined) out.push(el("p", "s-error", a.error));
  const add = button("Add app", "primary s-wide", "add:approve", () => void approve(a));
  if (a.busy) {
    add.disabled = true;
    add.replaceChildren(spinner(), "Adding…");
  }
  // A draft's review has no step before it to go back to.
  const back = a.from === "draft" ? undefined : button("Back", "ghost", "add:back", () => {
    void api.discardImport(s.token).catch(() => undefined);
    // Back to the address and subfolder as typed, so a wrong subfolder is one edit away; or to the list, as it was.
    adding = a.from === "folder" ? { step: "folder", busy: false, over: false }
      : a.list !== undefined ? { ...a.list, busy: false, picked: undefined, failed: undefined, error: undefined }
      : { step: "git", url: s.source.url ?? "", subfolder: s.source.subfolder ?? "", busy: false };
    render();
  });
  // While it is being added, nothing closes the dialog: Esc already doesn't, and the app would be added unseen.
  for (const b of [x, close, back]) if (b !== undefined) b.disabled = a.busy;
  const foot = el("div", "actions s-dialog-foot");
  if (back !== undefined) foot.append(back);
  foot.append(el("span", "grow"), close, add);
  out.push(foot);
  return out;
}

async function approve(a: Extract<Adding, { step: "review" }>): Promise<void> {
  if (a.busy) return;
  a.busy = true;
  a.error = undefined;
  render();
  let answer: { ok: true; id: string } | { ok: false; reason: string };
  try {
    answer = await api.approveImport(a.staged.token, [...a.on]);
  } catch (error) {
    answer = { ok: false, reason: messageOf(error) };
  }
  if (adding !== a) return;
  if (!answer.ok) {
    a.busy = false;
    a.error = answer.reason;
    render();
    return;
  }
  adding = undefined;
  // An added draft is installed: its row goes.
  if (a.draft !== undefined) drafted = drafted.filter((d) => d !== a.draft);
  await loadMicroapps();
  show({ kind: "microapp", id: answer.id });
}

function drawAdd(): void {
  if (adding === undefined) {
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
    delete dialog.dataset.step;
    return;
  }
  const opening = !dialog.open;
  const newStep = dialog.dataset.step !== adding.step;
  dialog.dataset.step = adding.step;
  dialog.classList.toggle("is-review", adding.step === "review");
  dialog.replaceChildren(...(adding.step === "folder" ? addFolder(adding) : adding.step === "git" ? addGit(adding)
    : adding.step === "make" ? addMake(adding) : adding.step === "community" ? addCommunity(adding) : addReview(adding)));
  // A new step starts at its top; a redraw of the same step (a switch flipped) keeps where the person had scrolled.
  if (newStep) dialog.scrollTop = 0;
  if (opening) {
    dialog.showModal();
    // Without preventScroll, focusing the review's pinned Add would scroll the dialog to its end.
    const first = adding.step === "git" ? "input" : adding.step === "make" ? "textarea" : ".primary, .c-btn";
    // With focusVisible off, it shows no ring till a key is pressed.
    dialog.querySelector<HTMLElement>(first)?.focus({ preventScroll: true, focusVisible: false });
  }
  markScroll();
}

// The review's buttons stay at the bottom while its content scrolls; a line above them shows while content is under them.
function markScroll(): void {
  dialog.classList.toggle("is-under", dialog.scrollTop + dialog.clientHeight < dialog.scrollHeight - 1);
}
// A click on the dim area around the folder, git or make step closes it, as Cancel does, unless a draft is starting. The review asks for Cancel, so a
// stray click never throws away what is being reviewed. Pressed and let go outside, so a text selection dragged out of
// a field doesn't close it.
let pressedOutside = false;
const outside = (event: MouseEvent) => {
  const r = dialog.getBoundingClientRect();
  return event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom;
};
dialog.addEventListener("mousedown", (event) => {
  pressedOutside = event.target === dialog && outside(event);
});
dialog.addEventListener("click", (event) => {
  const was = pressedOutside;
  pressedOutside = false;
  if (!was || event.target !== dialog || !outside(event)) return;
  if (adding?.step === "folder" || adding?.step === "git" || adding?.step === "community" || (adding?.step === "make" && !adding.busy)) closeAdd();
});
dialog.addEventListener("scroll", markScroll, { passive: true });
window.addEventListener("resize", markScroll);

// A folder dropped anywhere on settings while Microapps or the folder dialog is in front opens its review. Every other
// drop is refused here, so a dropped file never replaces the page.
document.addEventListener("dragover", (event) => event.preventDefault());
document.addEventListener("drop", (event) => {
  event.preventDefault();
  const file = event.dataTransfer?.files[0];
  if (file === undefined) return;
  if (adding?.step === "folder" || (adding === undefined && section.kind === "microapps")) dropFolder(file);
});

// ---- Shared sessions ----

type SharedField = "name" | "relay" | "discovery";
// The store would save an empty name; a name others see is asked for here.
const NO_NAME = "Choose a name others will see.";
const NO_RELAY = "Sessions need a relay. Type the address of one you or your team runs.";

function subLine(label: string, ...acts: Node[]): HTMLElement {
  const line = el("div", "line");
  line.append(el("span", "s-sub-label", label), ...acts);
  return line;
}

// One letter for each person, with their whole name as its title. Names are other people's words: set as text only.
function people(names: string[]): HTMLElement {
  const p = el("span", "s-people");
  p.append(...names.map((name) => {
    const letter = el("span", undefined, (Array.from(name)[0] ?? "").toUpperCase());
    letter.title = name;
    return letter;
  }));
  return p;
}

// Reads the sessions open now. True when the answer differs from the last, so an unchanged list redraws nothing.
async function loadSessions(): Promise<boolean> {
  let next: SharedSessionEntry[];
  try {
    next = await api.sessions.list();
  } catch {
    return false;
  }
  if (JSON.stringify(next) === JSON.stringify(openNow)) return false;
  openNow = next;
  if (ending !== undefined && !next.some((x) => x.microapp === ending)) ending = undefined;
  return true;
}

// Reads the list at once and then every LIST_MS while Shared sessions is on screen, and stops when another section is
// shown or the page is hidden. Called from show(), start() and a visibility change only, so drawing never starts a read.
function followSessions(): void {
  if (section.kind !== "shared" || document.hidden) {
    clearInterval(listTimer);
    listTimer = undefined;
    return;
  }
  if (listTimer !== undefined) return;
  const read = () => {
    if (listing) return;
    listing = true;
    void loadSessions().then((changed) => {
      listing = false;
      if (changed && section.kind === "shared") render();
    });
  };
  listTimer = setInterval(read, LIST_MS);
  read();
}

// Checks the relay in effect, on the person's click, and redraws with the answer. holdMs keeps the button's spinner at
// least that long. An answer about a relay whose address has changed since describes nothing on screen. Once it has
// settled, a button that held the focus has it again: drawing it disabled while it checked dropped it.
async function runRelayCheck(at: string, holdMs = 0): Promise<void> {
  const before = relayCheck;
  const relay = shared?.relay;
  const since = performance.now();
  relayCheck = "checking";
  render();
  await attempt(at, async () => {
    try {
      const answer = await api.sessions.checkRelay();
      await heldFor(since, holdMs);
      relayCheck = shared?.relay === relay ? answer : undefined;
    } catch (error) {
      await heldFor(since, holdMs);
      relayCheck = shared?.relay === relay ? before : undefined;
      throw error;
    }
  });
  if (document.activeElement === document.body) document.querySelector<HTMLElement>(`[data-key="${at}"]`)?.focus();
}

// The relay's Reachable line. It checks only on the person's click; the reason shown is Lobby's own words. With no relay
// in effect (only a saved address Lobby refuses) there is nothing to check.
function relayLine(): Node {
  const at = "check-relay";
  const c = relayCheck;
  const none = shared !== undefined && shared.relay === undefined;
  const word = none ? status("No relay", "")
    : c === undefined ? status("Not checked", "")
    : c === "checking" ? status("Checking…", "wait")
    : c.reachable ? status("Reachable", "on") : status("Not reachable", "");
  const detail = none ? NO_RELAY
    : c === undefined || c === "checking" ? undefined : c.reachable ? `Checked ${ago(Date.parse(c.at))} · ${c.ms} ms.` : c.reason;
  const check = button("Check again", "ghost", at, () => void runRelayCheck(at));
  check.disabled = none || c === "checking";
  const r = row(word, detail, check);
  const failed = problemFor(at);
  if (failed) r.querySelector(".grow")!.append(failed);
  return r;
}

// One row for each session open now. A host's End asks once; a guest's Leave goes at once. Both call leave.
function sessionRows(): Node[] {
  if (openNow.length === 0) return [row("No sessions open.")];
  return openNow.map((x) => {
    const id = x.microapp;
    const name = microapps.find((m) => m.id === id)?.name ?? id;
    const at = `session:${id}`;
    const leave = () => void attempt(at, async () => {
      await api.sessions.leave(id);
      ending = undefined;
      await loadSessions();
    });
    let r: HTMLElement;
    if (ending === id) {
      r = row(`End ${name}?`, "Everyone in it is taken out.",
        button("Cancel", "ghost", `cancel-end:${id}`, () => {
          ending = undefined;
          render();
        }),
        button("End session", "danger", `confirm-end:${id}`, leave));
    } else {
      const host = x.people.find((p) => p.participant === 0);
      const detail = [
        x.path === "direct" ? "Direct" : "Relay",
        x.role === "guest" && host !== undefined ? `hosted by ${host.name}` : undefined,
        x.state === "reconnecting" ? "Reconnecting" : undefined,
      ].filter((part) => part !== undefined).join(" · ");
      const action = x.role === "host"
        ? button("End", "ghost", `end:${id}`, () => {
          ending = id;
          render();
        })
        : button("Leave", "ghost", `leave:${id}`, leave);
      r = row(words(name, el("span", "s-badge", x.role === "host" ? "Hosting" : "Joined")), detail,
        people(x.people.map((p) => p.name)), action);
    }
    const failed = problemFor(at);
    if (failed) r.querySelector(".grow")!.append(failed);
    return r;
  });
}

// Reads the session settings as saved, or none when they could not be read.
async function loadShared(): Promise<void> {
  try {
    shared = await api.sessions.settings();
  } catch {
    shared = undefined;
  }
}

// One change to the session settings. Whatever the answer, they are read again, so the page draws only what was saved.
// Gives the refusal's reason, Lobby's words, or undefined once saved.
async function changeShared(patch: SharedPatch): Promise<string | undefined> {
  let reason: string | undefined;
  try {
    const answer = await api.sessions.setSettings(patch);
    if (!answer.ok) reason = answer.reason;
  } catch (error) {
    reason = messageOf(error);
  }
  await loadShared();
  return reason;
}

// A change from a switch or the access key, with its reason under the row it came from.
function saveShared(at: string, patch: SharedPatch): void {
  void changeShared(patch).then((reason) => {
    problem = reason === undefined ? undefined : { at, text: reason };
    render();
  });
}

// Saves a text field's draft, on the person's Enter or blur. Nothing is sent when it matches what is saved. A refused
// draft stays in its field, with the reason under it, until it is typed over.
function commitShared(field: SharedField, draft = drafts[field]): void {
  if (draft === undefined || shared === undefined) return;
  const text = field === "name" ? draft.text.trim() : draft.text;
  if (text === (shared[field] ?? "")) {
    if (drafts[field] === draft) delete drafts[field];
    render();
    return;
  }
  if (field === "name" && text === "") {
    draft.reason = NO_NAME;
    render();
    return;
  }
  void changeShared({ [field]: draft.text }).then((reason) => {
    if (reason !== undefined) {
      if (drafts[field] === draft) draft.reason = reason;
    } else {
      if (drafts[field]?.text === draft.text) delete drafts[field];
      // A check of one relay must not seem to describe another.
      if (field === "relay") relayCheck = undefined;
    }
    render();
  });
}

// A session setting typed as text. The typing is a draft that outlives a redraw until it is saved, and only the person's
// own Enter or blur saves it.
function sharedInput(label: string, field: SharedField, cls: string, key: string, placeholder = ""): HTMLInputElement {
  const draft = drafts[field];
  const input = el("input", `c-input s-input ${cls}${draft?.reason !== undefined ? " is-error" : ""}`);
  input.type = "text";
  input.value = draft?.text ?? shared?.[field] ?? "";
  input.placeholder = placeholder;
  input.spellcheck = false;
  input.disabled = shared === undefined;
  input.setAttribute("aria-label", label);
  input.dataset.key = key;
  input.addEventListener("input", () => {
    drafts[field] = { text: input.value };
    // Typing again clears the refusal in place; a render would move the caret.
    input.classList.remove("is-error");
    document.querySelector(`[data-refusal="${field}"]`)?.remove();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") commitShared(field);
  });
  // A redraw that takes the field away may blur it: that is not the person leaving it. The draft is taken now, as leaving
  // the section clears it before a press there has made its click.
  input.addEventListener("blur", () => {
    if (drawingShared || !input.isConnected) return;
    const draft = drafts[field];
    const commit = () => setTimeout(() => commitShared(field, draft));
    if (pressing) document.addEventListener("pointerup", commit, { once: true });
    else commit();
  });
  return input;
}

// Why a field's draft was refused, as text.
function refusal(field: SharedField): Node | undefined {
  const reason = drafts[field]?.reason;
  if (reason === undefined) return undefined;
  const r = el("div", "d s-error", reason);
  r.dataset.refusal = field;
  return r;
}

// What went wrong with a row, under it.
function under(r: HTMLElement, failed: Node | undefined): HTMLElement {
  if (failed) r.querySelector(".grow")!.append(failed);
  return r;
}

// The access key's line. The page is never given a key, only whether one is set. One the person types is kept only while
// the line is open: Save, Cancel and leaving the section drop it. A key goes with a relay of the person's own, so with
// none saved (the main relay is in effect) Add… is disabled and the line says why.
function keyLine(): Node {
  const at = "relay-key";
  if (newKey === undefined) {
    const set = shared?.accessKeySet === true;
    const change = button(set ? "Change…" : "Add…", "ghost", at, () => {
      newKey = "";
      problem = undefined;
      render();
      document.querySelector<HTMLElement>('[data-key="relay-key-input"]')?.focus();
    });
    const own = shared?.ownRelay === true;
    change.disabled = shared === undefined || !own;
    const word = el("span", "s-muted", set ? "Set" : "None");
    if (shared === undefined || own) return subLine("Access key", word, change);
    const why = el("span", "s-muted", "Set your own relay first.");
    why.dataset.key = "relay-key-hint";
    return subLine("Access key", word, change, why);
  }
  const done = () => {
    newKey = undefined;
    render();
    document.querySelector<HTMLElement>(`[data-key="${at}"]`)?.focus();
  };
  const input = el("input", "c-input s-input s-mono");
  input.type = "password";
  input.value = newKey;
  input.placeholder = "Access key";
  input.autocomplete = "off";
  input.setAttribute("aria-label", "Access key");
  input.dataset.key = "relay-key-input";
  const save = button("Save", "", "relay-key-save", () => {
    const key = newKey;
    done();
    if (key) saveShared(at, { accessKey: key });
  });
  save.disabled = newKey === "";
  const cancel = button("Cancel", "ghost", "relay-key-cancel", done);
  input.addEventListener("input", () => {
    newKey = input.value;
    save.disabled = input.value === "";
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !save.disabled) save.click();
    if (event.key === "Escape") {
      event.preventDefault();
      done();
    }
  });
  return subLine("Access key", input, save, cancel);
}

function renderShared(): Node[] {
  drawingShared = true;
  queueMicrotask(() => (drawingShared = false));
  // The relay's address and access key, laid out as the mockup's own relay. With nothing saved the address is the main
  // relay's (Task 106).
  const sub = el("div", "grow s-sub");
  sub.append(subLine("Address", sharedInput("Relay address", "relay", "is-wide s-mono", "relay-address", "wss://relay.example.com")));
  const refused = refusal("relay");
  if (refused) sub.append(subLine("", refused));
  sub.append(keyLine());
  const failed = problemFor("relay-key");
  if (failed) sub.append(subLine("", failed));
  const relay = el("div", "x-set top");
  relay.append(sub);
  return [
    ...heading("Shared sessions", "Lobby contacts the relay only when you start or join a session, or check it here."),
    group(undefined,
      under(row("Your name", "Shown to others in a session.", sharedInput("Your name", "name", "is-name", "your-name")), refusal("name"))),
    group("Relay", relay, relayLine()),
    group("Connection",
      under(row("Stay on the relay", "Slower, but others never see your IP address.",
        toggle("Stay on the relay", shared?.relayOnly ?? false, "stay-on-relay", (on) => saveShared("stay-on-relay", { relayOnly: on }), shared === undefined)),
      problemFor("stay-on-relay")),
      under(row("Address discovery", "A STUN server that helps Macs connect directly. Leave empty to use none.",
        sharedInput("Address discovery", "discovery", "is-wide s-mono", "discovery")), refusal("discovery"))),
    group("Invitations",
      row("Join with an invitation", undefined, button("Paste invitation…", "", "paste-invitation", () => void showJoin(false)))),
    group("Open now", ...sessionRows()),
  ];
}

// ---- Relay (ADR 0055) ----

// Custom relay's two fields, while the person has them open and unsaved: picked before any address of theirs is saved,
// or typed into since. The key is kept here only until it is saved or the section is left; the page is never given a
// saved one.
let relayForm: { address: string; key: string; reason?: string; saving: boolean } | undefined;
// Custom relay's fields open and close on the design system's expand curve (.s-reveal). The next draw plays the one
// asked for; defaultPicked holds Lobby's default on screen while the close plays and its save is under way.
let relayReveal: "opening" | "closing" | undefined;
let defaultPicked = false;
const REVEAL_MS = 300;
// Save and Check keep their spinner at least this long on this page, so a quick answer shows that something happened.
const RELAY_SPIN_MS = 1_000;
const heldFor = (since: number, ms: number) => new Promise<void>((done) => setTimeout(done, Math.max(0, since + ms - performance.now())));

// One of the two relays, as a radio. Nothing is picked while a save is under way.
function relayChoice(label: string, note: string, on: boolean, key: string, pick: () => void): HTMLElement {
  const c = el("div", "choice");
  c.setAttribute("role", "radio");
  c.setAttribute("aria-checked", String(on));
  c.tabIndex = 0;
  c.dataset.key = key;
  const l = el("span", "l");
  l.append(label, el("span", "faint", `(${note})`));
  c.append(el("span", `c-radio${on ? " on" : ""}`), l);
  activates(c, () => {
    if (!on && shared !== undefined && relayForm?.saving !== true) pick();
  });
  return c;
}

// Saves an empty address, which the core reads as its main relay and which clears a saved key with it. With no relay in
// effect (a saved address Lobby refuses) it clears that address too. The save goes at once; the redraw waits for the
// fields to have closed, and then takes the closed block away.
function pickDefault(): void {
  const clear = shared?.ownRelay === true || shared?.relay === undefined;
  const since = performance.now();
  relayForm = undefined;
  defaultPicked = true;
  relayReveal = "closing";
  if (clear) relayCheck = undefined;
  render();
  void (clear ? changeShared({ relay: "" }) : Promise.resolve(undefined)).then(async (reason) => {
    await heldFor(since, REVEAL_MS);
    defaultPicked = false;
    // A check that answered before the save was read back describes the relay just cleared.
    if (clear && reason === undefined) relayCheck = undefined;
    problem = reason === undefined ? undefined : { at: "relay-pick", text: reason };
    render();
  });
}

// Opens the fields on the saved address, if one of the person's own is still saved.
function pickCustom(): void {
  defaultPicked = false;
  relayForm = { address: shared?.ownRelay === true ? shared.relay ?? "" : "", key: "", saving: false };
  relayReveal = "opening";
  render();
  document.querySelector<HTMLElement>('[data-key="relay-address"]')?.focus({ preventScroll: true });
}

// A block that opens or closes on the design system's expand curve, or stands open when nothing is playing. A closing
// one is inert, so nothing in it can be reached while it goes.
function reveal(node: Node, play: "opening" | "closing" | undefined): HTMLElement {
  const r = el("div", `s-reveal${play === "opening" ? "" : " is-open"}`);
  r.inert = play === "closing";
  const inner = el("div");
  inner.append(node);
  r.append(inner);
  if (play !== undefined) requestAnimationFrame(() => requestAnimationFrame(() => r.classList.toggle("is-open", play === "opening")));
  return r;
}

// Saves the address and, when one is typed, the access key, in one change. An empty key field keeps a saved key only
// for the same address: a key belongs to one relay, so a new address clears it (ADR 0055). A refusal goes back to the
// address field, with the focus.
function saveRelay(): void {
  const f = relayForm;
  if (f === undefined || f.saving) return;
  const relay = f.address.trim();
  const patch: SharedPatch = { relay };
  if (f.key !== "") patch.accessKey = f.key;
  else if (relay !== (shared?.ownRelay === true ? shared.relay : undefined)) patch.accessKey = "";
  f.saving = true;
  f.reason = undefined;
  const since = performance.now();
  render();
  void changeShared(patch).then(async (reason) => {
    await heldFor(since, RELAY_SPIN_MS);
    // A check of the relay before this save describes nothing now, whether or not the page is still open.
    if (reason === undefined) relayCheck = undefined;
    const current = relayForm === f;
    if (current && reason === undefined) relayForm = undefined;
    if (current && reason !== undefined) {
      f.saving = false;
      f.reason = reason;
    }
    render();
    if (current && reason !== undefined) document.querySelector<HTMLElement>('[data-key="relay-address"]')?.focus();
  });
}

// Custom relay's Address and Access key, and Save. A saved key is never shown: its field says it is saved.
function relayFields(): HTMLElement {
  const f = relayForm;
  const saved = shared?.ownRelay === true ? shared.relay ?? "" : "";
  const busy = f?.saving === true;
  const open = () => relayForm ?? (relayForm = { address: saved, key: "", saving: false });
  const save = button("Save", "", "relay-save", saveRelay);
  const unchanged = () => relayForm === undefined || relayForm.address.trim() === "" || (relayForm.address.trim() === saved && relayForm.key === "");
  save.disabled = busy || unchanged();
  if (busy) save.replaceChildren(spinner(), "Saving…");
  const input = (key: string, type: string, value: string, placeholder: string, set: (form: NonNullable<typeof relayForm>, v: string) => void) => {
    const i = el("input", "c-input");
    i.type = type;
    i.value = value;
    i.placeholder = placeholder;
    i.spellcheck = false;
    i.autocomplete = "off";
    i.disabled = busy || shared === undefined;
    i.dataset.key = key;
    i.addEventListener("input", () => {
      const form = open();
      set(form, i.value);
      save.disabled = unchanged();
      // Typing again clears the refusal in place; a render would move the caret.
      if (form.reason === undefined) return;
      form.reason = undefined;
      document.querySelector('[data-key="relay-address"]')?.classList.remove("is-error");
      document.querySelector('[data-refusal="relay-save"]')?.remove();
    });
    i.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !save.disabled) saveRelay();
    });
    return i;
  };
  const addressInput = input("relay-address", "text", f?.address ?? saved, "wss://relay.example.com", (form, v) => (form.address = v));
  const below: Node[] = [];
  if (f?.reason !== undefined) {
    addressInput.classList.add("is-error");
    const why = el("div", "c-help err", f.reason);
    why.dataset.refusal = "relay-save";
    below.push(why);
  }
  const keyLabel = document.createDocumentFragment();
  keyLabel.append("Access key", el("span", "s-optional", "Optional"));
  const keyInput = input("relay-key", "password", f?.key ?? "", shared?.accessKeySet === true ? "Saved" : "", (form, v) => (form.key = v));
  const fields = el("div", "s-relay-fields");
  fields.append(labelledField("relay-address-field", "Address", addressInput, ...below), labelledField("relay-key-field", keyLabel, keyInput), save);
  return fields;
}

// Status, with its dot: dashed until the person clicks Check, then green Connected or grey Not connected with Lobby's
// reason. Checking contacts the relay; nothing else on this page does (threat model row 73). With no relay in effect (a
// saved address Lobby refuses) there is nothing to check, and the line says so.
function relayStatus(): HTMLElement {
  const at = "check-relay";
  const c = relayCheck;
  const checking = c === "checking";
  const known = c === undefined || checking ? undefined : c;
  const none = shared !== undefined && shared.relay === undefined;
  const [word, cls] = known === undefined ? ["Not checked", "none"] : known.reachable ? ["Connected", "on"] : ["Not connected", ""];
  const detail = none ? NO_RELAY
    : known === undefined ? undefined : known.reachable ? `Checked ${ago(Date.parse(known.at))} · ${known.ms} ms.` : known.reason;
  const check = button(known === undefined ? "Check" : "Check again", "", at, () => void runRelayCheck(at, RELAY_SPIN_MS));
  check.disabled = checking || shared?.relay === undefined;
  if (checking) check.replaceChildren(spinner(), "Checking…");
  return under(row(agentName("Status", word, cls), detail, check), problemFor(at));
}

function renderRelay(): Node[] {
  const custom = !defaultPicked && (shared?.ownRelay === true || relayForm !== undefined);
  const play = relayReveal;
  relayReveal = undefined;
  const defaultRow = el("div", "x-set");
  const defaultCol = el("div", "grow");
  // Not picked while no relay is in effect, so choosing it clears the address Lobby refuses.
  defaultCol.append(relayChoice("Lobby's default relay", "Free, run by Deskree", !custom && shared?.relay !== undefined, "relay:default", pickDefault));
  defaultRow.append(defaultCol);
  const customRow = el("div", "x-set top");
  const customCol = el("div", "grow");
  customCol.append(relayChoice("Custom relay", "One you or your team runs", custom, "relay:custom", pickCustom));
  if (custom || play === "closing") customCol.append(reveal(relayFields(), play));
  customRow.append(customCol);
  const connect = group("Connect through", under(defaultRow, problemFor("relay-pick")), customRow, relayStatus());
  // The two choices are one radio group, named by the group's title.
  const title = connect.querySelector(".c-sh")!;
  title.id = "relay-connect-title";
  const list = connect.querySelector(".x-setlist")!;
  list.setAttribute("role", "radiogroup");
  list.setAttribute("aria-labelledby", title.id);
  return [
    ...heading("Relay", "Lets microapps connect you with other people, like in a multiplayer game."),
    connect,
    group("Privacy",
      under(row("Hide your IP address", "Only the relay sees it, not the people you connect with. Connections are slower.",
        toggle("Hide your IP address", shared?.relayOnly ?? false, "hide-ip", (on) => saveShared("hide-ip", { relayOnly: on }), shared === undefined)),
      problemFor("hide-ip"))),
  ];
}

// ---- Joining a session (Task 101) ----

const JOIN_LEAD = "Paste the invitation someone sent you. Nothing connects until you press Join.";
const FROM_LINK = "This invitation came from a link. Nothing has joined yet.";
const HAVE = "The microapp's name, as the person who invited you wrote it. You have this microapp.";
const LACK = "The microapp's name, as the person who invited you wrote it. You don't have it: you review it before anything of it runs.";
// The session service's own words (src/main/sessions/service.ts): the page refuses an empty name with them before any call,
// and both go under the name field.
const JOIN_NO_NAME = "Choose a name to join with.";
const NAME_TAKEN = "Someone in this session already uses that name.";
const NOTHING_DONE = " Nothing was added or opened.";
const ADD_AND_JOIN = "Nothing is granted before you press Add and join. To join, turn on Shared sessions.";
const REPLACED = "Another invitation came from a link and replaced the one you were looking at. Check what it says before you join.";

// The join step while it is on screen. The text is what the person pasted; an invitation a link brought is never on this
// page, only its summary and the token that names it, and is joined in the main process (joinPending) only while it is
// still the one shown. The text field is kept across redraws, so typing in it keeps its caret. `noticeDrawn` is whether
// the address notice is on screen now: Join says it was seen only then. A review of a microapp the person lacks replaces
// the step until it is approved or cancelled. `shownAt` is when a link last put an invitation on screen, and a review's
// when it was drawn: Join, Enter in the name field and Add and join ignore a press sooner than SETTLE_MS after it, so a
// click meant for what was there before never acts on what a link just put there; both restart when the view is shown.
// `replaced` says a link replaced the invitation the person was looking at, and `replacing` that a link doing so is still
// being read, so a link right behind it replaces that one too.
interface JoinReview { staged: Staged; on: Set<string>; busy: boolean; error?: string; notice: boolean; shownAt: number }
interface Joining {
  area: HTMLTextAreaElement;
  text: string;
  fromLink: boolean;
  token: string | undefined;
  read: InvitationRead | undefined;
  reading: number;
  name: string;
  nameError?: string;
  refusal?: string;
  busy: boolean;
  noticeDrawn: boolean;
  shownAt: number;
  replaced: boolean;
  replacing: boolean;
  review?: JoinReview;
}
let joining: Joining | undefined;

function newJoining(): Joining {
  const area = el("textarea", "c-textarea s-mono");
  area.id = "s-join-text";
  area.placeholder = "lobby:join#…";
  area.spellcheck = false;
  area.autocomplete = "off";
  area.dataset.key = "join:text";
  const j: Joining = { area, text: "", fromLink: false, token: undefined, read: undefined, reading: 0, name: shared?.name ?? "", busy: false,
    noticeDrawn: false, shownAt: -SETTLE_MS, replaced: false, replacing: false };
  area.addEventListener("input", () => void readPasted(j));
  return j;
}

// The join step, empty, or with what the invitation a link brought says. A staged review on screen is discarded by show().
// `replacing` when it takes the place of an invitation the person was looking at, or of a step that was still doing so or
// already said so: links back to back, even the same link twice, keep the warning.
async function showJoin(fromLink: boolean, replacing = false): Promise<void> {
  const was = section.kind === "join" ? joining : undefined;
  const carried = replacing || was?.replaced === true || was?.replacing === true;
  show({ kind: "join" });
  if (fromLink) await fillFromLink(joining!, carried);
}

// Whether the join step has an invitation on screen, as a summary or its review.
const invitationShown = () => section.kind === "join" && joining !== undefined && (joining.read?.ok === true || joining.review !== undefined);

async function fillFromLink(j: Joining, replacing = false): Promise<void> {
  j.replacing = replacing;
  let read: PendingInvitationRead | undefined;
  try {
    read = await api.sessions.pendingInvitation();
  } catch {
    read = undefined;
  }
  // Typed into meanwhile: from then on it is the pasted text's step.
  if (joining !== j || j.text !== "") return;
  if (read?.ok === true) {
    j.fromLink = true;
    j.token = read.token;
    j.read = read;
  }
  j.replaced = replacing;
  j.replacing = false;
  j.shownAt = performance.now();
  render();
}

// Text typed or pasted is read in the main process, and nothing else is asked until Join. A late answer to an earlier text
// is dropped.
async function readPasted(j: Joining): Promise<void> {
  j.text = j.area.value;
  j.fromLink = false;
  j.token = undefined;
  j.read = undefined;
  j.refusal = undefined;
  j.replaced = false;
  j.replacing = false;
  const mine = ++j.reading;
  render();
  if (j.text === "") return;
  let read: InvitationRead;
  try {
    read = await api.sessions.readInvitation(j.text);
  } catch (error) {
    read = { ok: false, reason: messageOf(error) };
  }
  if (joining !== j || j.reading !== mine) return;
  j.read = read;
  render();
}

function callout(kind: string, ic: IconName, text: string): HTMLElement {
  const c = el("div", `c-callout ${kind}`.trim());
  c.append(icon(ic), el("span", undefined, text));
  const wrap = el("div", "s-callouts");
  wrap.append(c);
  return wrap;
}

// Join, as the person pressed it. A press too soon after a link put an invitation on screen does nothing. An empty name is
// refused here, before anything is read, prepared or fetched; any other name goes as typed, and the session service trims
// it and cuts it to 32 characters.
function pressJoin(j: Joining, event: Event): void {
  if (joining !== j || j.busy || j.review !== undefined || j.read?.ok !== true) return;
  if (event.timeStamp - j.shownAt < SETTLE_MS) return;
  j.refusal = undefined;
  if (j.name.trim() === "") {
    j.nameError = JOIN_NO_NAME;
    render();
    return;
  }
  j.nameError = undefined;
  void joinNow(j, j.read.microapp.id, j.noticeDrawn, false);
}

// One join of the invitation on screen, pasted or from a link. `notice` is whether the address notice was on screen when
// Join was pressed, and `approved` whether the microapp was added for this join.
async function joinNow(j: Joining, id: string, notice: boolean, approved: boolean): Promise<void> {
  j.busy = true;
  render();
  const opts: SeenNotice = notice ? { sawAddressNotice: true } : undefined;
  let answer: JoinAnswer;
  try {
    answer = j.fromLink ? await api.sessions.joinPending(j.name, j.token ?? "", opts) : await api.sessions.join(j.text, j.name, opts);
  } catch (error) {
    answer = { ok: false, reason: messageOf(error) };
  }
  if (joining !== j) {
    if ("review" in answer) void api.discardImport(answer.review.token).catch(() => undefined);
    return;
  }
  j.busy = false;
  if ("review" in answer) {
    const staged = answer.review;
    j.review = { staged, on: new Set(staged.asks.filter((a) => a.startOn).map((a) => a.key)), busy: false, notice, shownAt: performance.now() };
  } else if (answer.ok) {
    // Settings closes, and the microapp's page opens in the session.
    api.openTab(id);
  } else if (answer.reason === directWords()) {
    // The setting changed behind the page: read again, the notice is drawn, and Join can be pressed again.
    await loadShared();
    if (joining !== j) return;
    if (shared?.relayOnly !== false) j.refusal = approved ? answer.reason : `${answer.reason}${NOTHING_DONE}`;
  } else if (answer.reason === NAME_TAKEN || answer.reason === JOIN_NO_NAME) {
    j.nameError = answer.reason;
  } else {
    if ("pending" in answer) {
      // Another link replaced the one shown: nothing was asked, and what it says now is shown with the page's own words.
      j.read = answer.pending;
      j.token = answer.pending?.ok === true ? answer.pending.token : undefined;
      j.replaced = true;
      j.shownAt = performance.now();
    } else j.refusal = approved ? answer.reason : `${answer.reason}${NOTHING_DONE}`;
  }
  render();
}

// Add and join: the review's approval, then the summary read again, so the step says the person has it, then the same
// join again, with the same name and notice. A refusal after that shows on the step, where it can be corrected.
async function addAndJoin(j: Joining, event: Event): Promise<void> {
  const r = j.review;
  if (r === undefined || r.busy || !r.on.has("shared-sessions") || event.timeStamp - r.shownAt < SETTLE_MS) return;
  r.busy = true;
  r.error = undefined;
  render();
  let answer: { ok: true; id: string } | { ok: false; reason: string };
  try {
    answer = await api.approveImport(r.staged.token, [...r.on]);
  } catch (error) {
    answer = { ok: false, reason: messageOf(error) };
  }
  if (joining !== j || j.review !== r) return;
  if (!answer.ok) {
    r.busy = false;
    r.error = answer.reason;
    render();
    return;
  }
  j.review = undefined;
  let read: PendingInvitationRead | InvitationRead | undefined;
  try {
    read = j.fromLink ? await api.sessions.pendingInvitation() : await api.sessions.readInvitation(j.text);
  } catch {
    read = undefined;
  }
  if (joining !== j) return;
  // A link's summary is taken only while it is the one shown; the join with the shown token says if another replaced it.
  if (!j.fromLink || (read?.ok === true && "token" in read && read.token === j.token)) j.read = read;
  await joinNow(j, r.staged.id, r.notice, true);
}

// Cancel in the review: its staged copy goes, and the step is back as it was.
function cancelReview(j: Joining): void {
  const r = j.review;
  if (r === undefined || r.busy) return;
  j.review = undefined;
  void api.discardImport(r.staged.token).catch(() => undefined);
  render();
}

// The name to join with: the saved one at first, used for this join only. Typing clears its refusal in place.
function joinName(j: Joining): HTMLInputElement {
  const input = el("input", `c-input s-input is-name${j.nameError !== undefined ? " is-error" : ""}`);
  input.type = "text";
  input.value = j.name;
  input.placeholder = "Your name";
  input.spellcheck = false;
  input.autocomplete = "off";
  input.disabled = j.busy;
  input.setAttribute("aria-label", "Your name");
  input.dataset.key = "join:name";
  input.addEventListener("input", () => {
    j.name = input.value;
    if (j.nameError === undefined) return;
    j.nameError = undefined;
    input.classList.remove("is-error");
    document.querySelector('[data-refusal="join-name"]')?.remove();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") pressJoin(j, event);
  });
  return input;
}

function renderJoin(): Node[] {
  const j = joining ??= newJoining();
  if (j.review !== undefined) return renderJoinReview(j, j.review);
  const out: Node[] = [
    microappPage.crumbs(["Shared sessions", "crumb:shared", () => show({ kind: "shared" })], ["Join a session"]),
    ...heading("Join a session", JOIN_LEAD),
  ];
  if (j.replaced) out.push(callout("warning", "triangle-alert", REPLACED));
  if (j.fromLink) out.push(callout("", "link", FROM_LINK));
  const read = j.read;
  const refused = !j.fromLink && read?.ok === false ? read.reason : undefined;
  if (j.area.value !== j.text) j.area.value = j.text;
  j.area.disabled = j.busy;
  const box = el("div", "s-paste");
  const label = el("label", "c-label", "Invitation");
  label.htmlFor = j.area.id;
  box.append(label, j.area);
  if (refused !== undefined) box.append(el("div", "c-help err", refused));
  out.push(group(undefined, box));
  const ok = read?.ok === true ? read : undefined;
  j.noticeDrawn = false;
  if (ok !== undefined) {
    // The microapp's name is the inviter's words, set as text; the relay's host is the one Lobby would connect to.
    out.push(group("What the invitation says",
      row(words(el("span", "s-said", ok.microapp.name), el("span", "c-tag", "Their words")), ok.have ? HAVE : LACK,
        el("span", "s-badge", ok.have ? "On this Mac" : "Not on this Mac")),
      row("Relay", el("span", "s-mono", ok.relayHost))));
    if (shared?.relayOnly === false) {
      out.push(callout("warning", "triangle-alert", directWords()));
      j.noticeDrawn = true;
    }
    let nameError: HTMLElement | undefined;
    if (j.nameError !== undefined) {
      nameError = el("div", "d s-error", j.nameError);
      nameError.dataset.refusal = "join-name";
    }
    out.push(group(undefined, under(row("Your name", "Shown to others in a session.", joinName(j)), nameError)));
  }
  if (j.refusal !== undefined) out.push(callout("danger", "triangle-alert", j.refusal));
  const go = button(ok?.have === false ? "Review and join…" : "Join", "primary", "join:go", (event) => pressJoin(j, event));
  go.disabled = ok === undefined || j.busy;
  if (j.busy) go.replaceChildren(spinner(), "Joining…");
  const acts = el("div", "s-actions");
  acts.append(button("Cancel", "ghost", "join:cancel", () => show({ kind: "shared" })), go);
  out.push(acts);
  return out;
}

// The review of a microapp the person lacks, as the in-page update review lays it out: where it came from, decision 7's
// warning when it applies, and one switch per ask, starting where the importer says.
function renderJoinReview(j: Joining, r: JoinReview): Node[] {
  const s = r.staged;
  const title = el("h1");
  title.append(el("span", "s-said", s.name));
  const out: Node[] = [
    microappPage.crumbs(["Shared sessions", "crumb:shared", () => show({ kind: "shared" })],
      ["Join a session", "crumb:join", () => cancelReview(j)], ["Review"]),
    title,
    el("p", "s-lead", s.source.kind === "session" ? `${s.version} · From a session` : s.version),
  ];
  let source: Node;
  if (s.source.kind === "session") {
    const f = document.createDocumentFragment();
    f.append("A session on ", el("span", "s-mono", j.read?.ok === true ? j.read.relayHost : ""),
      ". It was sent by the host's Lobby and checked against the invitation.");
    source = f;
  } else source = el("span", "s-mono", from(s.source));
  out.push(group(undefined, row("From", source)));
  const mixed = s.findings.find((f) => f.code === "sessions-with-acting")?.message;
  if (mixed !== undefined) out.push(callout("warning", "triangle-alert", mixed));
  out.push(el("p", "s-asks-head", s.heading));
  const rows = s.asks.length === 0 ? [emptyRow("Needs no permissions")] : s.asks.map((ask) => {
    const label = ask.label;
    const flip = (next: boolean) => {
      if (next) r.on.add(ask.key);
      else r.on.delete(ask.key);
      render();
    };
    const set = (next: boolean) => {
      if (next && mixed !== undefined && completesMix((k) => r.on.has(k), ask.key)) {
        void confirmTurnOn(label, mixed).then((yes) => yes && flip(true));
      } else flip(next);
    };
    const tag = TAGS[ask.weight] === undefined ? [] : [el("span", `c-tag is-${ask.weight}`, TAGS[ask.weight])];
    const sw = toggle(label, r.on.has(ask.key), `join:switch:${ask.key}`, set, r.busy);
    if (ONE_LINE(ask.key)) return row(label, undefined, ...tag, sw);
    return row(permissionTitle(label, ask.weight), ask.text, ...tag, sw);
  });
  if (s.ownSessionControls) rows.push(row(OWN_CONTROLS, OWN_CONTROLS_DETAIL));
  out.push(group(undefined, ...rows));
  if (r.error !== undefined) out.push(el("p", "s-error", r.error));
  const add = button("Add and join", "primary", "join:approve", (event) => void addAndJoin(j, event));
  add.disabled = r.busy || !r.on.has("shared-sessions");
  if (r.busy) add.replaceChildren(spinner(), "Adding…");
  const cancel = button("Cancel", "ghost", "join:cancel-review", () => cancelReview(j));
  cancel.disabled = r.busy;
  const foot = el("div", "s-foot");
  foot.append(el("div", "d", ADD_AND_JOIN), cancel, add);
  out.push(foot);
  return out;
}

// ---- Privacy ----

// A Clear asks once, as Remove does: the row becomes the question, and only its own Clear acts.
function clearRow(what: "sessions" | "opens", label: string, detail: string, question: string, answer: string,
  act: () => Promise<void>): HTMLDivElement {
  const at = `clear-${what}`;
  const r = row(label, detail, button("Clear", "ghost", at, () => {
    void confirmAsk(question, answer, "Clear", "danger solid").then((yes) => {
      if (yes) void attempt(at, act);
    });
  }));
  const failed = problemFor(at);
  if (failed) r.querySelector(".grow")!.append(failed);
  return r;
}

// A Show in Finder button, with what went wrong under its row.
function showRow(label: string | Node, detail: string | undefined, key: string, disabled: boolean, act: () => Promise<void>): HTMLDivElement {
  const show = button("Show in Finder", "ghost", key, () => void attempt(key, act));
  show.disabled = disabled;
  const r = row(label, detail, show);
  const failed = problemFor(key);
  if (failed) r.querySelector(".grow")!.append(failed);
  return r;
}

// "3 December", with the year only when it isn't this one.
function dayMonth(at: number): string {
  const date = new Date(at);
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year });
}

function renderPrivacy(): Node[] {
  const days = opened === undefined ? "…" : String(opened);
  const opens = clearRow("opens", "Days you opened Lobby", `${days} in the last 14 days`,
    "Clear the days you opened Lobby?", "Lobby forgets these dates and starts again tomorrow.", async () => {
      await api.privacy.clearOpens();
      opened = (await api.openedDays()).last14;
    });
  opens.dataset.key = "opened";
  const none = backups !== undefined && backups.length === 0;
  return [
    ...heading("Privacy"),
    group(undefined,
      clearRow("sessions", "Agent sessions", "Lobby keeps each session's folder, title and status, never your prompts.",
        "Clear agent sessions?", "Your agents keep their sessions. Running ones come back when they next report.",
        () => api.privacy.clearSessions()),
      opens,
      // Nothing is said until the list is read: "No backup yet" could be untrue.
      showRow("Agent settings backups", backups?.[0] !== undefined ? `Saved on ${dayMonth(backups[0].savedAt)}`
        : none ? "No backup yet. Lobby makes one when it first changes your agent's settings." : undefined,
      "show-backups", backups === undefined || none, () => api.privacy.showBackups()),
      showRow("Lobby's folder", "Where Lobby keeps your settings, apps and their data.", "show-folder", false, () => api.privacy.showFolder())),
  ];
}

// ---- Updates ----

function renderUpdates(): Node[] {
  const u = mock.updates;
  return [
    ...heading("Updates"),
    group(undefined,
      row(words(`Lobby ${u.version}`, status("Up to date", "on")), u.checked, inert("Check now", "", "check-update")),
      row("Check for updates automatically", undefined,
        sampleToggle("Check for updates automatically", u.automatic, "auto-update", (on) => (u.automatic = on)))),
    group("What's new", ...u.releases.map((r) =>
      row(words(r.version, r.onThisMac ? el("span", "s-badge", "On this Mac") : undefined), r.detail, inert("Read", "ghost", `read:${r.version}`)))),
  ];
}

// ---- drawing ----

function render(): void {
  const active = document.activeElement as HTMLElement | null;
  const focused = active?.dataset?.key;
  // A field being typed in keeps its caret and selection through the redraw.
  const caret = active instanceof HTMLInputElement && active.selectionStart !== null ? [active.selectionStart, active.selectionEnd ?? active.selectionStart] as const : undefined;
  renderSide();
  if (section.kind === "microapp") {
    const id = section.id;
    const m = microapps.find((x) => x.id === id);
    if (m === undefined && !microappsRead) {
      content.replaceChildren();
    } else if (m === undefined) {
      section = { kind: "microapps" };
      microappPage.leave();
    } else content.replaceChildren(...microappPage.renderMicroapp(m));
  }
  if (section.kind !== "agents") picking = undefined;
  const pages: Record<Page, () => Node[]> = {
    general: renderGeneral, agents: renderAgents, microapps: microappPage.renderMicroapps, relay: renderRelay, shared: renderShared, privacy: renderPrivacy, updates: renderUpdates,
  };
  if (section.kind === "join") content.replaceChildren(...renderJoin());
  else if (section.kind !== "microapp") content.replaceChildren(...pages[section.kind]());
  drawAdd();
  if (focused !== undefined) {
    const again = document.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`);
    again?.focus();
    if (caret !== undefined && again instanceof HTMLInputElement && again.selectionStart !== null) again.setSelectionRange(...caret);
  }
}

function show(next: Section): void {
  section = next;
  if (adding?.step === "review") void api.discardImport(adding.staged.token).catch(() => undefined);
  adding = undefined;
  if (joining?.review !== undefined) void api.discardImport(joining.review.staged.token).catch(() => undefined);
  joining = next.kind === "join" ? newJoining() : undefined;
  ending = undefined;
  problem = undefined;
  picking = undefined;
  drafts = {};
  newKey = undefined;
  relayForm = undefined;
  relayReveal = undefined;
  defaultPicked = false;
  microappPage.leave();
  render();
  content.scrollTop = 0;
  followSessions();
}

// Asked at start and on each harness status: a backup appears only when Connect changes an existing settings file.
async function loadBackups(): Promise<void> {
  try {
    backups = await api.privacy.backups();
  } catch {
    backups = undefined;
  }
}

async function loadMicroapps(): Promise<void> {
  try {
    microapps = await api.microapps();
  } catch {
    microapps = [];
  }
  microappsRead = true;
}

async function chrome(): Promise<void> {
  api.onFullScreen((full) => root.classList.toggle("is-full-screen", full));
  try {
    const bar = await api.chrome();
    root.style.setProperty("--lobby-board-bar-height", `${bar.barHeight}px`);
    root.style.setProperty("--lobby-board-bar-inset", `${bar.inset}px`);
    root.classList.toggle("is-full-screen", bar.fullScreen);
  } finally {
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add("is-ready")));
  }
}

// ---- closing ----

// Home, an app's tab or Escape closes settings. The gear only shows where you are: pressing it again keeps settings open.
const close = () => api.close();
const home = document.querySelector<HTMLElement>(".c-tab.home")!;

// The open apps' tabs, after Home, as Home's bar shows them and none in front: settings is. A tab brings its app to the
// front and closes settings; its close button closes the app and settings stays.
const tabStrip = home.parentElement!;
const tabTemplate = document.querySelector<HTMLTemplateElement>(".x-apptab-template")!;
async function showTabs(): Promise<void> {
  const tabs = await api.tabs().catch(() => []);
  for (const old of tabStrip.querySelectorAll(":scope > .x-apptab, :scope > .x-pair")) old.remove();
  const make = (t: { id: string; name: string }) => {
    const tab = tabTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
    tab.dataset.id = t.id;
    tab.title = t.name;
    tab.querySelector(".t")!.textContent = t.name;
    const x = tab.querySelector<HTMLElement>(".x")!;
    x.setAttribute("aria-label", `Close ${t.name}`);
    const openIt = () => api.openTab(t.id);
    const closeIt = (event: Event) => {
      event.stopPropagation();
      api.closeTab(t.id);
    };
    tab.addEventListener("click", openIt);
    x.addEventListener("click", closeIt);
    for (const [node, act] of [[tab, openIt], [x, closeIt]] as const) {
      node.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        act(event);
      });
    }
    return tab;
  };
  for (let k = 0; k < tabs.length; k++) {
    const t = tabs[k]!;
    const next = tabs[k + 1];
    if (t.split === "left" && next?.split === "right") {
      const pair = el("span", "x-pair");
      // The Separate button, as Home's bar has it.
      const apart = el("button", "x-unsplit");
      apart.type = "button";
      apart.setAttribute("aria-label", `Separate ${t.name} and ${next.name}`);
      apart.title = "Separate";
      apart.innerHTML = iconSvg("columns-2");
      apart.addEventListener("click", () => api.separate(t.id));
      pair.append(make(t), make(next), apart);
      tabStrip.append(pair);
      k++;
    } else tabStrip.append(make(t));
  }
}
api.onTabs(() => void showTabs());
home.addEventListener("click", close);
home.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    close();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (answerConfirm !== undefined) {
    event.preventDefault();
    answerConfirm(false);
    return;
  }
  if (adding !== undefined) {
    event.preventDefault();
    if (!adding.busy || (adding.step !== "review" && adding.step !== "make")) closeAdd();
    return;
  }
  if (picking !== undefined) {
    closePick();
    return;
  }
  if (microappPage.escape()) {
    render();
    return;
  }
  if (ending !== undefined) {
    ending = undefined;
    render();
    return;
  }
  if (joining?.review !== undefined) {
    cancelReview(joining);
    return;
  }
  close();
});
document.addEventListener("visibilitychange", followSessions);
document.addEventListener("pointerdown", () => (pressing = true), true);
document.addEventListener("pointerup", () => (pressing = false), true);
// A hash change keeps the document, and its frame: #shared shows Shared sessions, and #join the join step.
window.addEventListener("hashchange", () => {
  if (location.hash === "#shared") show({ kind: "shared" });
  const id = /^#microapp:([a-z0-9][a-z0-9-]{0,39})$/.exec(location.hash)?.[1];
  if (id !== undefined) show({ kind: "microapp", id });
  if (location.hash === "#join") void showJoin(true);
});
// A lobby: link came while settings was open: the join step replaces whatever was on screen (Task 101).
api.onJoinStep(() => void showJoin(true, invitationShown()));
api.onCommunityAdd((path) => {
  const folder = communityFolder(path);
  if (folder !== undefined) addFromCommunity(folder);
});
// A click anywhere but an open menu puts it away.
document.addEventListener("click", () => {
  if (picking === undefined) return;
  picking = undefined;
  render();
});

// ---- start ----

// On screen (it may have been made ahead, hidden): it fades in from here (settings.css). The style is read first so the
// fade starts from nothing.
api.onShown(() => {
  void getComputedStyle(document.body).opacity;
  root.classList.add("is-shown");
  // A link's invitation put on the join step while the view was hidden settles from now, when it can be seen.
  if (joining?.fromLink === true) joining.shownAt = performance.now();
  if (joining?.review !== undefined) joining.review.shownAt = performance.now();
});

async function start(): Promise<void> {
  const [h, m, g, l] = await Promise.all([
    api.harnessStatus().catch(() => [] as HarnessStatus[]),
    api.taskModel().catch(() => ""),
    api.general().catch(() => undefined),
    api.launcherStatus().catch(() => undefined),
    loadMicroapps(),
    loadBackups(),
    loadShared(),
    chrome().catch(() => undefined),
  ]);
  harnesses = h;
  model = m;
  general = g;
  launcher = l;
  if (ADD_FROM_HASH !== undefined) openAdd(ADD_FROM_HASH, false);
  if (COMMUNITY_FROM_HASH !== undefined) addFromCommunity(COMMUNITY_FROM_HASH);
  // Opened on the join step, it is filled in from a link before the view is shown.
  if (section.kind === "join") {
    joining = newJoining();
    await fillFromLink(joining);
  }
  render();
  followSessions();
  await showTabs();
  // Laid out with the real bar and every section filled: the view may be shown now, so nothing moves as it opens.
  api.ready();
  api.onHarnessStatus((all) => {
    harnesses = all;
    render();
    void loadBackups().then(render);
  });
  api.onMicroappsChange(() => {
    void Promise.all([loadMicroapps(), loadSessions()]).then(() => render());
  });
  api.openedDays().then(({ last14 }) => {
    opened = last14;
    render();
  }).catch(() => undefined);
}

void start();

export {};
