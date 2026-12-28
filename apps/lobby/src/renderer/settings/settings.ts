// The settings page: a sidebar on the left (General, Agents, Microapps, Privacy, Updates) and the
// chosen section on the right. Every word that came from outside Lobby (a status reason, the plan, a microapp's name,
// a path) is put on the page as text, never as markup. Nothing here decides anything: each change is a call the main
// process checks. The parts with no backend yet show the sample values in samples.ts and change only this page; Shared
// sessions' settings are real (Task 100), and so is joining a session with an invitation (Task 101).
import type { LauncherStatus } from "../../main/launcher";
import type { RelayCheck } from "../../main/sessions/relay-check";
import type { PendingInvitationRead } from "../../main/settings/sessions";
import { TASK_HARNESSES, type TaskAgentChoices } from "../../shared/task-agents";
import { AGENT_PAGES, type TaskFailure } from "../../shared/task-failure";
import { HARNESS_IDS } from "../../shared/harness-ids";
import type { HarnessId, HarnessStatus, InvitationRead, SharedSessionEntry, SharedSessionSettings } from "../../shared/types";
import { iconSvg, type IconName } from "../../shared/icons";
import type { UpdateAllState } from "../../shared/update-all";
import { COMMUNITY_REPO } from "../../shared/community";
import { DOCS_LINK } from "../../shared/docs";
import { sizeWords as sizeOf } from "../../shared/size";
import { from, microappPages, ONE_LINE, OWN_CONTROLS, OWN_CONTROLS_DETAIL, TAGS, type Microapp, type MicroappApi, type Staged, type Weight } from "./microapp-page";
import { SAMPLES, type SampleHarness, type StartAs } from "./samples";
import { panelHandle, setPanelWidth } from "../panel-resize";

type Theme = "system" | "light" | "dark";
interface General { openAtLogin: boolean; menuBar: boolean; sound: boolean; dockBadge: boolean; theme: Theme; githubLogin: boolean }
// Lobby's own updates as the main process gives them (src/main/updates.ts).
type UpdatePhase =
  | { kind: "unavailable"; reason: string; watching?: true; newer?: string } | { kind: "idle" } | { kind: "checking" } | { kind: "downloading" }
  | { kind: "ready"; version: string; notes: string } | { kind: "up-to-date" } | { kind: "failed"; reason: string };
interface UpdatesState { version: string; phase: UpdatePhase; automatic: boolean; checkedAt?: number }
type SharedPatch = { relay?: string; accessKey?: string; relayOnly?: boolean; discovery?: string; name?: string };
// What a join gives back: joined, the review of a microapp the person lacks, or why not (src/main/settings/sessions.ts),
// with what the pending invitation says now when another link replaced the one shown.
type JoinAnswer = { ok: true } | { review: Staged } | { ok: false; reason: string; pending?: PendingInvitationRead };
interface SettingsApi extends MicroappApi {
  harnessStatus(): Promise<HarnessStatus[]>;
  onHarnessStatus(cb: (all: HarnessStatus[]) => void): () => void;
  harnessPlan(id: string): Promise<string>;
  harnessConnect(id: string): Promise<HarnessStatus>;
  harnessDisconnect(id: string): Promise<HarnessStatus>;
  agentStatus(id: string): Promise<AgentStatus>;
  agentPlan(id: string): Promise<string>;
  agentConnect(id: string): Promise<AgentStatus>;
  agentDisconnect(id: string): Promise<AgentStatus>;
  taskModel(): Promise<string>;
  setTaskModel(model: string): Promise<void>;
  taskAgent(): Promise<HarnessId>;
  setTaskAgent(id: HarnessId): Promise<void>;
  taskChoices(id: HarnessId): Promise<TaskAgentChoices>;
  openAgentPage(id: HarnessId): Promise<void>;
  setTaskChoice(id: HarnessId, choice: { model?: string; effort?: string }): Promise<void>;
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
  updates: {
    state(): Promise<UpdatesState>;
    check(): Promise<UpdatesState>;
    install(): Promise<boolean>;
    setAutomatic(on: boolean): Promise<UpdatesState>;
    openReleases(): Promise<void>;
  };
  onUpdatesChange(cb: () => void): () => void;
  chooseFolderToImport(): Promise<Staged | null>;
  importDroppedFolder(file: File): Promise<Staged>;
  chooseArtifact(): Promise<Staged | null>;
  importDroppedArtifact(file: File): Promise<Staged>;
  importArtifactLink(url: string, claude: boolean): Promise<Staged>;
  stopArtifactLink(): Promise<void>;
  importGit(url: string, subfolder?: string): Promise<Staged>;
  openCommunity(view?: string | null): void;
  communityApp(id: string): Promise<{ name: string; path: string; icon: boolean } | null>;
  communityPlace(): Promise<number | null>;
  stageMaking(id: string): Promise<Staged>;
  makingApp(id: string): Promise<{ name: string; icon: boolean } | null>;
  onMakingAdd(cb: (id: string) => void): () => void;
  openDocs(): void;
  docsPlace(): Promise<number | null>;
  closeDocs(): void;
  home(): void;
  sessions: {
    list(): Promise<SharedSessionEntry[]>; leave(microapp: string): Promise<void>; checkRelay(): Promise<RelayCheck>;
    settings(): Promise<SharedSessionSettings>;
    setSettings(patch: SharedPatch): Promise<{ ok: true } | { ok: false; reason: string }>;
    readInvitation(text: string): Promise<InvitationRead>;
    pendingInvitation(): Promise<PendingInvitationRead | undefined>;
    join(text: string, name: string): Promise<JoinAnswer>;
    joinPending(name: string, token: string): Promise<JoinAnswer>;
  };
  onMicroappsChange(cb: () => void): () => void;
  components: {
    list(): Promise<ComponentsList>;
    remove(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;
    showFolder(): Promise<void>;
    onChange(cb: () => void): () => void;
  };
  chrome(): Promise<{ barHeight: number; inset: number; end?: number; fullScreen: boolean; panelWidth?: number }>;
  setPanelWidth(width: number): void;
  onPanelWidth(cb: (width: number) => void): () => void;
  onFullScreen(cb: (full: boolean) => void): () => void;
  ready(): void;
  tabs(): Promise<{ id: string; name: string; split?: "left" | "right" }[]>;
  onTabs(cb: () => void): () => void;
  openTab(id: string): void;
  closeTab(id: string): void;
  separate(id: string): void;
  onShown(cb: () => void): () => void;
  onJoinStep(cb: () => void): () => void;
  onCommunityAdd(cb: (id: string) => void): () => void;
  close(): void;
}

const api = (window as unknown as { lobbySettings: SettingsApi }).lobbySettings;
const root = document.documentElement;
const side = document.querySelector<HTMLElement>(".s-side")!;
// The sidebar's edge (ADR 0072): dragged, it changes Home's list of installed apps too.
const sidebarEdge = panelHandle(side, "left", { save: (width) => api.setPanelWidth(width) });
const content = document.querySelector<HTMLElement>(".s-content")!;

// Cursor is now Grok Build, and still keeps its hooks in ~/.cursor (ADR 0075).
const HARNESS_NAMES: Record<string, string> = {
  "claude-code": "Claude Code", codex: "Codex", cursor: "Grok Build (Cursor)", opencode: "OpenCode", antigravity: "Antigravity",
};
const HARNESS_LOGOS: Record<string, string> = { "claude-code": "CC", codex: "CX", cursor: "GB", opencode: "OC", antigravity: "AG" };
// Codex runs a hook only once the person trusts it, so until its first event the row says how.
const CODEX_TRUST = "In Codex, type /hooks and trust Lobby's hook.";
// The theme as the Theme row names it, and the value each is saved as.
const THEMES = { System: "system", Light: "light", Dark: "dark" } as const satisfies Record<string, Theme>;
type ThemeName = keyof typeof THEMES;
// What a task on each agent besides Claude Code inherits and can reach, shown under the Agent row (ADR 0083).
const TASK_INHERITS: Partial<Record<HarnessId, string>> = {
  cursor: "Its tasks use your own Cursor rules, MCP servers and command allowlist, and can read any folder, not only the ones you gave the app.",
  opencode: "Its tasks use your own OpenCode providers, plugins and MCP servers. Lobby makes it ask before every command, edit and folder outside the task's.",
  codex: "Its tasks use your own Codex settings and MCP servers, and can read any folder, not only the ones you gave the app. One that can change files asks before each command it starts and each edit; a read-only one runs commands without asking, in Codex's sandbox, which stops them changing files.",
  antigravity: "Its tasks use your own Antigravity rules, hooks and MCP servers. They ask before every command, edit and read outside the folders you gave the app, unless one of your hooks or a read you always allow says otherwise, and can use the computer's /tmp folder without asking.",
};
// Beside an agent in the Agent menu that can't run a task until something is put right; its row says what (ADR 0086).
const LACKS: Partial<Record<TaskFailure, string>> = { "not-installed": "Program not found", "signed-out": "Not signed in", setting: "Needs a setting changed" };
// A confirm button ignores a click this soon after it appears: a click meant for something else lands on nothing.
const SETTLE_MS = 400;
// How often the sessions open now are read again, only while Shared sessions is on screen. list() reads Lobby's own
// state and contacts no relay.
const LIST_MS = 1_000;

type Page = "general" | "agents" | "microapps" | "components" | "relay" | "shared" | "privacy" | "updates";
// Settings › Components, as the main process reads them (src/main/components/components.ts, ADR 0091).
interface ComponentItem {
  id: string; name: string;
  parts: { name: string; bytes: number; shared: boolean }[];
  state: "unavailable" | "missing" | "partial" | "downloading" | "ready";
  here: number;
  progress?: { bytes: number; of: number };
}
interface ComponentsList { folder: string; bytes: number; list: ComponentItem[] }
type Section = { kind: Page } | { kind: "microapp"; id: string } | { kind: "join" };
// Settings opens on General, or on Microapps when Home's add menu asked for it: #microapps, or #add-folder, #add-git and #add-artifact
// with that way's dialog open. It opens on Shared sessions at #shared, which nothing in Lobby sets while that section is
// out of the sidebar, and on the join step at #join, which a lobby: link opens (Task 101).
const ADD_FROM_HASH = location.hash === "#add-folder" ? "folder" : location.hash === "#add-git" ? "git"
  : location.hash === "#add-artifact" ? "artifact" : undefined;
// #community:<id> opens the review of that app of Lobby's public microapps repository, from Install in the Community
// tab (ADR 0056).
const COMMUNITY_FROM_HASH = /^#community:([a-z0-9][a-z0-9-]{0,39})$/.exec(location.hash)?.[1];
// #making:<n> opens the review of an app made in the Community tab (ADR 0104).
const MAKING_FROM_HASH = /^#making:([1-9][0-9]{0,8})$/.exec(location.hash)?.[1];
// #microapp:<id> opens on that microapp's own page, from its permission ask's Open settings.
const MICROAPP_FROM_HASH = /^#microapp:([a-z0-9][a-z0-9-]{0,39})$/.exec(location.hash)?.[1];
let section: Section = MICROAPP_FROM_HASH !== undefined ? { kind: "microapp", id: MICROAPP_FROM_HASH }
  : location.hash === "#join" ? { kind: "join" }
  : { kind: location.hash === "#microapps" || ADD_FROM_HASH !== undefined || COMMUNITY_FROM_HASH !== undefined || MAKING_FROM_HASH !== undefined ? "microapps"
    : location.hash === "#agents" ? "agents"
    : location.hash === "#shared" ? "shared" : location.hash === "#updates" ? "updates" : location.hash === "#components" ? "components" : "general" };
let harnesses: HarnessStatus[] = [];
// "Let my agent operate Lobby" for each agent (Task 29, ADR 0084), once read.
interface AgentStatus { on: boolean; reachable: boolean; reason?: string; covers: string; installed: boolean }
const operators = new Map<HarnessId, AgentStatus>();
let model = "";
let microapps: Microapp[] = [];
let updateAllNow: UpdateAllState = {};   // where Update all is, read with the list
let microappsRead = false;   // until the list is first read, a microapp's page from the address waits for it
let opened: number | undefined;
// The general settings as last saved, or undefined when they could not be read.
let general: General | undefined;
// Lobby's own update state as last read, or undefined when it could not be read.
let updates: UpdatesState | undefined;
// The lobby command as the launcher last reported it, or undefined when it could not be read.
let launcher: LauncherStatus | undefined;
// The agent settings backups that exist, once known.
let backups: { path: string; savedAt: number }[] | undefined;
let components: ComponentsList | undefined;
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
// The sample values, as this page has changed them. A copy, so samples.ts stays as written.
const mock = structuredClone(SAMPLES);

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
const ACTING = ["agent-act", "commands", "local"];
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
  // What microapps need downloaded, which Lobby asks for and keeps (ADR 0091).
  { kind: "components", name: "Components", icon: "folder" },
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

// The launcher's note: its sentence, then the line that puts its folder on the PATH as code.
function launcherNote(note: string, line: string | undefined): HTMLElement {
  const n = el("div", "s-note", note);
  if (line !== undefined) n.append(el("pre", "c-code", line));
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
    const short = /[\\/]\.local[\\/]bin[\\/]lobby(\.cmd)?$/.exec(s.path)?.[0];
    detail.append(el("span", "s-mono", short === undefined ? s.path : `~${short}`));
    if (s.note !== undefined) detail.append(launcherNote(s.note, s.line));
    r = row(words(label, status("Installed", "on")), detail, button("Remove", "ghost", at, act(() => api.removeLauncher())));
    if (s.note !== undefined) r.classList.add("top");
  } else {
    detail.append("Adds the lobby command, to make and check microapps from a terminal.");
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
  // Removed after connecting (ADR 0082): never green, and the row says why Disconnect is still there.
  if (!h.installed && h.hooks !== "not-installed") {
    const left = h.id === "opencode" ? "Lobby's plugin is still in its plugins folder" : "Lobby's hooks are still in its settings";
    return { word: "Not installed", cls: "none", detail: `${left}. Disconnect takes them out.` };
  }
  if (h.hooks === "receiving") {
    const when = h.lastHookEventAt === undefined ? "" : ` Last update ${ago(h.lastHookEventAt)}.`;
    return { word: "Connected", cls: "on", detail: when.trim() };
  }
  // Only "Connected" is shown, with a green dot, and once events arrive, when the last one came (the product owner,
  // 2026-12-04). An agent that isn't connected shows no status: its Connect button says it.
  if (h.hooks === "installed-silent") return { word: "Connected", cls: "on", detail: h.id === "codex" ? CODEX_TRUST : "" };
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
        if (!await confirmConnect(name, plan, h.id === "codex" ? CODEX_TRUST : undefined, h.id === "opencode")) return;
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
  for (const extra of [reason, failed, connected && h.installed ? lacking(h.id) : undefined]) if (extra) r.querySelector(".grow")!.append(extra);
  return [r];
}

// What a connected agent still needs before Lobby can run a task on it, with a way to look again once it is put right
// (ADR 0086). Each connected agent is asked once per open of settings.
function lacking(id: HarnessId): HTMLElement | undefined {
  loadChoices(id);
  const c = choices.get(id);
  if (c?.missing === undefined) return undefined;
  const line = el("div", "d s-error");
  line.append("Can't run Lobby's tasks yet. ", ...withLink(id, c.error ?? ""), " ");
  line.dataset.lacks = id;
  const again = el("button", "s-more", checking.has(id) ? "Checking…" : "Check again");
  again.type = "button";
  again.dataset.key = `check:${id}`;
  again.addEventListener("click", () => {
    if (checking.has(id)) return;
    checking.add(id);
    loadChoices(id, true);
    render();
  });
  line.append(again);
  return line;
}

// An agent's words with the web address in them, when they name one, as a link that opens in the browser.
function withLink(id: HarnessId, words: string): (Node | string)[] {
  const page = AGENT_PAGES[id];
  const at = page === undefined ? -1 : words.indexOf(page);
  if (page === undefined || at === -1) return [words];
  const link = el("button", "s-link", page);
  link.type = "button";
  link.setAttribute("role", "link");
  link.dataset.key = `page:${id}`;
  link.addEventListener("click", () => void api.openAgentPage(id).catch(() => undefined));
  return [words.slice(0, at), link, words.slice(at + page.length)];
}

// The file or folder an installer's plan names on its first line, with the home folder written ~.
function planPlace(plan: string): string | undefined {
  return /\bin (\/.+|[A-Z]:\\.+):$/iu.exec(plan.split("\n")[0] ?? "")?.[1]
    ?.replace(/^\/(?:Users|home)\/[^/]+\//u, "~/").replace(/^[A-Z]:\\Users\\[^\\]+\\/iu, "~\\");
}

// The installer's exact plan, behind "Exact changes", after the facts.
function factsAndPlan(facts: HTMLElement, plan: string): HTMLElement {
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
  const box = el("div", "s-connect");
  box.append(facts, toggle, exact);
  return box;
}

// What connecting does, in a dialog over the page so the row never moves: why, three plain facts, and the installer's
// exact plan behind "Exact changes". The plan's first line names the settings file.
// A plugin (OpenCode, ADR 0076) is a file of Lobby's own, so its facts say that no file of the person's changes.
function confirmConnect(name: string, plan: string, then?: string, plugin = false): Promise<boolean> {
  const file = planPlace(plan);
  const facts = el("ul", "s-facts");
  const changes = el("li");
  if (plugin) {
    changes.append("Adds Lobby's plugin to ", file === undefined ? "its plugins folder" : el("code", "s-path", file));
    facts.append(changes, el("li", undefined, "Changes no file of yours"), el("li", undefined, `${name} picks it up the next time it starts`));
  } else {
    changes.append("Adds hooks to ", file === undefined ? "its settings file" : el("code", "s-path", file));
    facts.append(changes, el("li", undefined, "Saves a copy of that file first"), el("li", undefined, "Keeps your other hooks and settings"));
  }
  if (then !== undefined) facts.append(el("li", undefined, `Then: ${then}`));
  return confirmAsk(`Connect ${name}?`, `Apps can then see your ${name} sessions: each one's folder, title and status. Only apps you allow can see them.`, "Connect", "primary", factsAndPlan(facts, plan));
}

// "Let my agent operate Lobby" (Task 29, ADR 0021, 0084): an agent's sessions get Lobby's tools and the tools of every
// app whose "Share tools with your agents" switch is on. How each agent takes Lobby's server: with its own mcp command,
// in its own file of MCP servers, or from a plugin file of Lobby's. Grok Build reads its file only when it starts.
// asks: the agent asks before each MCP tool call unless told otherwise, as its docs say.
type ToolsWay = { by: "command"; command: string } | { by: "file" } | { by: "plugin" };
const TOOLS_WAYS: Record<HarnessId, { way: ToolsWay; restart?: string; asks: boolean }> = {
  "claude-code": { way: { by: "command", command: "claude mcp" }, asks: true },
  codex: { way: { by: "command", command: "codex mcp" }, asks: false },
  cursor: { way: { by: "file" }, restart: "Grok Build", asks: true },
  opencode: { way: { by: "plugin" }, asks: false },
  antigravity: { way: { by: "file" }, asks: true },
};

function operatorRow(id: HarnessId): Node {
  const name = HARNESS_NAMES[id]!;
  const status = operators.get(id);
  const on = status?.on ?? false;
  const installed = status?.installed ?? false;
  const { restart } = TOOLS_WAYS[id];
  const word = on ? (!installed ? "Not installed" : status!.reachable ? "On" : "Not reachable") : "";
  const detail = on && !installed ? "Lobby's entry is still there. Turn this off to take it out."
    : on && !status!.reachable ? (status!.reason ?? "Lobby could not start its connector.")
    : on ? (restart !== undefined
      ? `${restart} gets Lobby's tools and your shared apps' tools when you restart it.`
      : `New ${name} sessions get Lobby's tools and your shared apps' tools. A session that was already running gets them when you start it again.`)
    : `Lets your ${name} sessions use Lobby's tools, and the tools of apps you share with your agents, such as Ask-me desk.`;
  const sw = toggle(`Let ${name} use Lobby's tools`, on, `operate:${id}`, (next) => {
    void attempt(`operate:${id}`, async () => {
      if (next) {
        const plan = await api.agentPlan(id);
        if (!await confirmOperate(id, plan)) return;
        operators.set(id, await api.agentConnect(id));
      } else {
        operators.set(id, await api.agentDisconnect(id));
      }
    });
  }, status === undefined || (!installed && !on));
  const r = row(agentName(name, word, on && installed && status!.reachable ? "on" : ""), detail, sw);
  r.dataset.operator = id;
  r.prepend(logo(HARNESS_LOGOS[id]!));
  const failed = problemFor(`operate:${id}`);
  if (failed) r.querySelector(".grow")!.append(failed);
  return r;
}

// What turning it on does, before it does it, with the installer's exact command or change behind "Exact changes".
function confirmOperate(id: HarnessId, plan: string): Promise<boolean> {
  const name = HARNESS_NAMES[id]!;
  const { way, restart, asks } = TOOLS_WAYS[id];
  const facts = el("ul", "s-facts");
  if (way.by === "command") {
    facts.append(
      el("li", undefined, `Adds an MCP server named lobby to ${name}, with ${name}'s own ${way.command} command`),
      el("li", undefined, "Keeps your other MCP servers as they are"));
  } else if (way.by === "file") {
    const file = planPlace(plan);
    const adds = el("li");
    adds.append("Adds an MCP server named lobby to ", file === undefined ? "its MCP file" : el("code", "s-path", file));
    facts.append(adds, el("li", undefined, "Saves a copy of that file first"), el("li", undefined, "Keeps your other MCP servers as they are"));
  } else {
    facts.append(el("li", undefined, "Adds Lobby's plugin file to its plugins folder"), el("li", undefined, "Changes no file of yours"));
  }
  facts.append(
    el("li", undefined, asks ? `${name} still asks you before each tool call, as it does for any tool` : `${name} asks before a tool call as its own approval settings say`),
    el("li", undefined, `Then: ${restart !== undefined ? `restart ${restart}` : "start a new session"} to get the tools`));
  return confirmAsk(`Let ${name} use Lobby's tools?`,
    `Your ${name} sessions can then use Lobby's board commands and the tools of each app whose "Share tools with your agents" switch is on.`,
    "Turn on", "primary", factsAndPlan(facts, plan));
}

// A harness Lobby can't connect yet. Its button is off.
function sampleHarnessRow(s: SampleHarness): Node {
  const r = row(s.name, s.detail, inert("Connect…", "s-agent-act", `sample-harness:${s.id}`, true));
  r.prepend(logo(s.logo));
  return r;
}

// The agent Lobby's tasks run on, and what each agent offers, once asked. undefined: being asked now.
let taskAgent: HarnessId = "claude-code";
const choices = new Map<HarnessId, TaskAgentChoices | undefined>();
const checking = new Set<HarnessId>(); // asked again on the person's click, not answered yet

// Asks the main process for an agent's menus, once per open of settings or after a change; another agent's answer
// arrives on its own, so the page draws "Asking…" until it does.
function loadChoices(id: HarnessId, again = false): void {
  if (choices.has(id) && !again) return;
  // Asked again after a change, the menu keeps showing what it had until the answer comes.
  if (!choices.get(id)) choices.set(id, undefined);
  void api.taskChoices(id).then(
    (c) => { choices.set(id, c); },
    () => { choices.set(id, { models: [], efforts: [], error: "Lobby could not ask this agent. Try again." }); },
  ).then(() => {
    checking.delete(id);
    render();
  });
}

const nameIn = (list: { value: string; name: string }[], value: string | undefined) => list.find((o) => o.value === value)?.name ?? value;

function chooseAgent(id: HarnessId): void {
  closePick();
  if (id === taskAgent) return;
  void attempt("task-agent", async () => {
    await api.setTaskAgent(id);
    taskAgent = await api.taskAgent();
    loadChoices(taskAgent);
  });
}

// model or effort null: the agent's own default.
function chooseTaskOption(kind: "model" | "effort", value: string | null): void {
  const id = taskAgent;
  const c = choices.get(id);
  // An effort ends the choosing; a model leaves the menu open on its new efforts, as before.
  if (kind === "effort") closePick();
  if (!c) return;
  const next = { model: c.model, effort: c.effort, [kind]: value ?? undefined };
  // A new model may offer other efforts: the effort goes back to that model's default.
  if (kind === "model" && value !== c.model) next.effort = id === "claude-code" ? c.effort : undefined;
  void attempt("model", async () => {
    await api.setTaskChoice(id, next);
    if (id === "claude-code") model = await api.taskModel();
    loadChoices(id, true);
  });
}

const PICK_KEYS = { model: "pick", agent: "pick-agent" } as const;

function closePick(): void {
  const was = picking;
  picking = undefined;
  render();
  if (was !== undefined) document.querySelector<HTMLElement>(`[data-key="${PICK_KEYS[was]}"]`)?.focus();
}

// choose undefined: the item is shown off, with note beside its name saying why.
function menuItem(kind: "agent" | "model" | "effort", name: string, on: boolean, choose: (() => void) | undefined, key = name, note?: string): HTMLButtonElement {
  const mi = el("button", `mi${on ? " on" : ""}`);
  mi.type = "button";
  mi.setAttribute("role", "menuitemradio");
  mi.setAttribute("aria-checked", String(on));
  mi.dataset.key = `${kind}:${key}`;
  mi.append(on ? icon(TICK) : el("span", "s-tick-space"), el("span", undefined, name));
  if (note !== undefined) mi.append(el("span", "mi-note", note));
  if (choose) mi.addEventListener("click", choose);
  else mi.setAttribute("aria-disabled", "true");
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
      const all = [...menu.querySelectorAll<HTMLElement>(".mi:not([aria-disabled])")];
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
  const id = taskAgent;
  const c = choices.get(id);
  const agentName = HARNESS_NAMES[id] ?? id;
  if (c === undefined) return row("Model and effort", `Asking ${agentName} what it offers…`);
  const modelText = (c.model !== undefined ? nameIn(c.models, c.model) : undefined)
    ?? (c.defaultModel !== undefined ? `Default (${nameIn(c.models, c.defaultModel)})` : "Default");
  const effortText = c.effort !== undefined ? nameIn(c.efforts, c.effort) : "Default";
  const text = c.efforts.length > 0 ? `${modelText} · ${effortText}` : modelText;
  const label = c.efforts.length > 0 ? "Model and effort" : "Model";
  const items = (): Node[] => [
    el("div", "mh", "Model"),
    ...(id === "claude-code" ? [] : [menuItem("model", c.defaultModel !== undefined ? `Default (${nameIn(c.models, c.defaultModel)})` : "Default", c.model === undefined, () => chooseTaskOption("model", null), "default")]),
    ...c.models.map((o) => menuItem("model", o.name, o.value === c.model, () => chooseTaskOption("model", o.value), o.value)),
    ...(c.efforts.length === 0 ? [] : [
      el("hr"),
      el("div", "mh", "Effort"),
      menuItem("effort", "Default", c.effort === undefined, () => chooseTaskOption("effort", null), "default"),
      ...c.efforts.filter((o) => o.value !== "default").map((o) => menuItem("effort", o.name, o.value === c.effort, () => chooseTaskOption("effort", o.value), o.value)),
    ]),
  ];
  const r = c.error !== undefined && c.models.length === 0
    ? row(label, undefined)
    : row(label, undefined, picker("model", label, text, items));
  const grow = r.querySelector(".grow")!;
  if (c.error !== undefined) grow.append(el("div", "d s-error", c.error));
  const failed = problemFor("model");
  if (failed) grow.append(failed);
  return r;
}

// Every agent Lobby can run a task on and that the person connected (or chose before). One that lacks something is off,
// with a word for what; its row above says how to put it right. Claude Code is always there: tasks ran only on it before ADR 0083.
function agentPicker(): HTMLElement {
  const connected = (h: HarnessStatus) => h.installed && h.hooks !== "not-installed";
  const usable = TASK_HARNESSES.filter((id) => id === "claude-code" || id === taskAgent || harnesses.some((h) => h.id === id && connected(h)));
  return picker("agent", "Agent", HARNESS_NAMES[taskAgent] ?? taskAgent, () => [
    ...usable.map((id) => {
      const missing = choices.get(id)?.missing;
      const lacks = missing === undefined ? undefined : LACKS[missing];
      return menuItem("agent", HARNESS_NAMES[id] ?? id, id === taskAgent, lacks === undefined ? () => chooseAgent(id) : undefined, id, lacks);
    }),
  ]);
}

function agentRow(): Node {
  const r = row("Agent", TASK_INHERITS[taskAgent], agentPicker());
  const failed = problemFor("task-agent");
  if (failed) r.querySelector(".grow")!.append(failed);
  return r;
}

function renderAgents(): Node[] {
  const a = mock.agents;
  loadChoices(taskAgent);
  return [
    ...heading("Agents"),
    group("Connected agents", ...harnesses.flatMap(harnessRows),
      ...a.harnesses.filter((x) => !harnesses.some((h) => h.id === x.id)).map(sampleHarnessRow)),
    group("Agents that can use Lobby's tools", ...HARNESS_IDS.map(operatorRow)),
    group("Tasks started in Lobby",
      agentRow(),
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

// The ways to add one, above the installed list (the product owner, 2026-12-07). From a folder and From git open the add
// dialog on their step; Community apps opens the Community tab (ADR 0057), in place of With your agent.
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
    way("artifact", "file", "Claude artifact", () => openAdd("artifact")),
    way("community", "users", "Community apps", () => api.openCommunity()),
  );
  return ways;
}

// Beside the page's title: the Docs tab (ADR 0061), as Home's + menu opens it. Settings closes over it.
function docsLink(): HTMLElement {
  const b = button(DOCS_LINK, "ghost s-docs", "docs", () => api.openDocs());
  b.append(icon("circle-help"));
  return b;
}

const microappPage = microappPages({
  api, microapps: () => microapps, updateAllState: () => updateAllNow, reload: loadMicroapps,
  render, show, attempt, problemFor, settleMs: SETTLE_MS, el, icon, button, toggle, row, group, heading, emptyRow, activates, logo, appLogo, spinner,
  initials, commandLine, permissionTitle, completesMix, confirmAsk, confirmTurnOn, addWays, docsLink, generalToggle,
});

// ---- Adding a microapp: a dialog over settings ----

// The dialog's step: choosing a folder, typing a git address, a Community app being fetched, or the review any of them
// leads to. A Community app's steps keep its id (`app`): leaving them goes back to its page in the Community tab. So do
// those of an app made there, whose id is making:<n>.
// Drawn again on each render.
type Adding =
  | { step: "folder"; busy: boolean; over: boolean; error?: string }
  // `by`: which of its two ways was used last, so its spinner and its error show there.
  | { step: "artifact"; url: string; by: "link" | "file"; claude?: true; busy: boolean; over: boolean; error?: string }
  | { step: "git"; url: string; subfolder: string; busy: boolean; error?: string }
  | { step: "community"; app: string; name: string; icon: boolean; busy: boolean; error?: string }
  | { step: "review"; from: "folder" | "artifact" | "git" | "community"; app?: string; staged: Staged; on: Set<string>; busy: boolean; error?: string };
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

function openAdd(way: "folder" | "artifact" | "git", draw = true): void {
  adding = way === "git" ? { step: "git", url: "", subfolder: "", busy: false }
    : way === "artifact" ? { step: "artifact", url: "", by: "link", busy: false, over: false } : { step: "folder", busy: false, over: false };
  if (draw) render();
}

// Install in the Community tab: the app's review at once, with its name and logo from the list while its folder of
// Lobby's public repository is fetched; a refusal shows there too. Main gives the folder, from the list it last read.
async function addFromCommunity(id: string): Promise<void> {
  if (adding?.busy === true && adding.step !== "community") return;
  if (adding?.step === "review") void api.discardImport(adding.staged.token).catch(() => undefined);
  const app = await api.communityApp(id).catch(() => null);
  section = { kind: "microapps" };
  const a: Adding = { step: "community", app: id, name: app?.name ?? "", icon: app?.icon ?? false, busy: false };
  adding = a;
  if (app === null) {
    a.error = "Lobby couldn't find this app. Try again from Community.";
    render();
    return;
  }
  void stageWith("community", () => api.importGit(COMMUNITY_REPO, app.path));
}

// Review and add on an app made in the Community tab (ADR 0104): the same steps, from the folder Lobby made it in.
async function addMaking(id: string): Promise<void> {
  if (adding?.busy === true && adding.step !== "community") return;
  if (adding?.step === "review") void api.discardImport(adding.staged.token).catch(() => undefined);
  const app = await api.makingApp(id).catch(() => null);
  section = { kind: "microapps" };
  adding = { step: "community", app: `making:${id}`, name: app?.name ?? "", icon: app?.icon ?? false, busy: false };
  void stageWith("community", () => api.stageMaking(id));
}

// Cancel, the x, Esc or Back. A Community app's steps go back to its page in the Community tab, and settings closes:
// it was opened only for that review.
function closeAdd(): void {
  const app = adding?.step === "community" || adding?.step === "review" ? adding.app : undefined;
  if (adding?.step === "artifact" && adding.busy && adding.by === "link") void api.stopArtifactLink().catch(() => undefined);
  if (adding?.step === "review") void api.discardImport(adding.staged.token).catch(() => undefined);
  adding = undefined;
  render();
  if (app !== undefined) api.openCommunity(app);
}

// What staging gave: a review, or, when it cannot be added, the reason back on the step it came from, so the person
// can try another folder or address without leaving the dialog.
// `a` is the step that started it: a dialog closed and opened again meanwhile is a new step, and the old result is not
// its own.
function staged(a: Extract<Adding, { step: "folder" | "artifact" | "git" | "community" }>, result: Staged | null): void {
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
  } else {
    adding = { step: "review", from: a.step, ...(a.step === "community" ? { app: a.app } : {}), staged: result, busy: false,
      on: new Set(result.asks.filter((x) => x.startOn).map((x) => x.key)) };
  }
  render();
}

async function stageWith(from: "folder" | "artifact" | "git" | "community", fn: () => Promise<Staged | null>): Promise<void> {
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
  if (adding.step !== "folder" && adding.step !== "artifact") return;
  adding.over = false;
  // A page dropped where a folder is asked for is a Claude artifact: no microapp is one file.
  if (adding.step === "folder" && /\.html?$/i.test(file.name)) adding = { step: "artifact", url: "", by: "file", busy: false, over: false };
  if (adding.step === "artifact" && !adding.busy) adding.by = "file";
  const step = adding.step;
  void stageWith(step, () => step === "artifact" ? api.importDroppedArtifact(file) : api.importDroppedFolder(file));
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

// The two ways that take something from the person's disk: a microapp's folder, or a Claude artifact's file.
const DROPS = {
  folder: { title: "Add from a folder", about: "Pick a folder that has a lobby.json. You see what the app can do before you add it.",
    choose: "Choose folder…", busy: "Reading the folder…", drop: "Drop a microapp folder here, or", again: "Drop another folder here, or" },
  artifact: { title: "Add a Claude artifact", about: "Lobby makes an app from it. You see what the app can do before you add it.",
    choose: "Choose file…", busy: "Making the app…", drop: "Or drop its .html file here, or", again: "Drop another file here, or" },
};

function addFolder(a: Extract<Adding, { step: "folder" | "artifact" }>): Node[] {
  const words = DROPS[a.step];
  const byLink = a.step === "artifact" && a.by === "link";
  const failed = a.error !== undefined && !a.busy && !byLink;
  const zone = el("div", `s-drop${a.over ? " is-over" : ""}`);
  zone.dataset.key = "add:drop";
  const choose = button(words.choose, "", "add:choose", () => {
    if (a.step === "artifact") a.by = "file";
    void stageWith(a.step, () => a.step === "artifact" ? api.chooseArtifact() : api.chooseFolderToImport());
  });
  choose.disabled = a.busy;
  if (a.busy && !byLink) {
    choose.replaceChildren(spinner(), words.busy);
  }
  // A folder that could not be read says why inside the zone, in red, above the way to try another.
  const line = el("div", "s-drop-t");
  if (failed) {
    const why = el("span", "s-drop-err", a.error);
    why.setAttribute("role", "alert");
    line.append(why, el("br"), words.again);
  } else line.append(words.drop);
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
  return [dialogHead(words.title, words.about), ...(a.step === "artifact" ? [artifactLinkField(a)] : []), zone];
}

// The artifact's link, with Get beside it: a public artifact is downloaded, and for a private one the person's
// own Claude Code opens to save the page while Lobby waits.
function artifactLinkField(a: Extract<Adding, { step: "artifact" }>): HTMLElement {
  const get = () => {
    const url = a.url.trim();
    a.by = "link";
    if (url === "") {
      a.error = "Paste the artifact's link.";
      render();
      return;
    }
    a.claude = undefined;
    void stageWith("artifact", async () => {
      const first = await api.importArtifactLink(url, false);
      // One that is not public: the person is told Claude Code opens to save it, as it does. Closed meanwhile, it doesn't.
      if (first.private !== true || adding !== a) return first;
      void api.discardImport(first.token).catch(() => undefined);
      a.claude = true;
      render();
      return api.importArtifactLink(url, true);
    });
  };
  const input = addInput("add:url", a.url, "https://claude.ai/artifact/…", a, (v) => (a.url = v), get);
  const go = button("Get", "primary", "add:fetch", get);
  go.disabled = a.busy;
  if (a.busy && a.by === "link") go.replaceChildren(spinner(), a.claude ? "Waiting…" : "Getting…");
  const field = labelledField("s-add-link", "Link", input);
  const line = el("div", "s-field-line");
  input.replaceWith(line);
  line.append(input, go);
  if (a.error !== undefined && a.by === "link") {
    input.classList.add("is-error");
    const why = el("div", "c-help err s-add-err", a.error);
    why.setAttribute("role", "alert");
    field.append(why);
  } else field.append(el("div", "c-help", a.busy && a.claude ? "This one isn't public, so Claude Code is opening in your terminal to save it. If it asks about the folder, choose Yes, I trust this folder. The app shows here next."
    : "A public artifact is added right away. For a private one, your Claude Code opens to save it."));
  return field;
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

// A text field of the dialog. Enter does what its button does.
function addInput(key: string, value: string, placeholder: string, a: { busy: boolean; error?: string }, set: (v: string) => void, enter: () => void): HTMLInputElement {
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
    if (event.key === "Enter") enter();
  });
  return i;
}

function addGit(a: Extract<Adding, { step: "git" }>): Node[] {
  const input = (key: string, value: string, placeholder: string, set: (v: string) => void) => addInput(key, value, placeholder, a, set, () => fetch());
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

// Where a git microapp under review came from, with the git icon. A folder's path is left out: the person just chose it.
function sourceLine(s: Staged): HTMLElement | undefined {
  if (s.source.kind !== "git" || s.source.url === undefined) return undefined;
  const text = `${s.source.url}${s.source.subfolder ? ` · ${s.source.subfolder}` : ""}`;
  const line = el("span", "s-review-src");
  line.title = text;
  line.append(icon("git-branch"), el("span", undefined, text));
  return line;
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
  if (s.notes !== undefined && s.notes.length > 0) out.push(group("What won't work in Lobby", ...s.notes.map((n) => row(n))));
  // The check's other notes (build files, unknown fields) are for the app's author: `lobby check` shows them, the review doesn't.
  if (a.error !== undefined) out.push(el("p", "s-error", a.error));
  const add = button(s.update === undefined ? "Add app" : "Update app", "primary s-wide", "add:approve", () => void approve(a));
  if (a.busy) {
    add.disabled = true;
    add.replaceChildren(spinner(), s.update === undefined ? "Adding…" : "Updating…");
  }
  const back = button("Back", "ghost", "add:back", () => {
    if (a.from === "community") {
      closeAdd();
      return;
    }
    void api.discardImport(s.token).catch(() => undefined);
    // Back to the address and subfolder as typed, so a wrong subfolder is one edit away.
    adding = a.from === "folder" ? { step: "folder", busy: false, over: false }
      : a.from === "artifact" ? { step: "artifact", url: s.source.url ?? "", by: "link", busy: false, over: false }
      : { step: "git", url: s.source.url ?? "", subfolder: s.source.subfolder ?? "", busy: false };
    render();
  });
  // While it is being added, nothing closes the dialog: Esc already doesn't, and the app would be added unseen.
  for (const b of [x, close, back]) b.disabled = a.busy;
  const foot = el("div", "actions s-dialog-foot");
  foot.append(back);
  foot.append(el("span", "grow"), close, add);
  out.push(foot);
  return out;
}

const iconOf = (app: string): string => (app.startsWith("making:") ? `/_making/${app.slice("making:".length)}/icon` : `/_community/${encodeURIComponent(app)}/icon`);

// A Community app's review while its folder is fetched: the review's own head, from the list's name and logo, with the
// fetch, or its refusal, under the name. Back and Cancel go back to its page in the Community tab.
function addCommunity(a: Extract<Adding, { step: "community" }>): Node[] {
  const top = el("div", "s-dialog-head");
  top.append(appLogo(a.name, a.icon ? iconOf(a.app) : undefined), closeButton());
  const head = el("div", "s-review-head");
  const meta = el("div", "s-review-meta s-review-wait");
  if (a.error === undefined) meta.append(spinner(), a.app.startsWith("making:") ? `Reading ${a.name}…` : `Fetching ${a.name}…`);
  head.append(top, dialogTitle(a.name || (a.app.startsWith("making:") ? "Your app" : "Community app")), meta);
  const out: Node[] = [head];
  if (a.error !== undefined) out.push(el("p", "s-error", a.error));
  const foot = el("div", "actions s-dialog-foot");
  foot.append(button("Back", "ghost", "add:back", closeAdd), el("span", "grow"), button("Cancel", "", "add:cancel", closeAdd));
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
  // From the Community tab: back to the app's page there, which now says Installed and has Open. The board reloads
  // after an install and keeps that page.
  // One made there has gone from its list, so its own page here is where it is opened and changed from.
  if (a.app !== undefined && !a.app.startsWith("making:")) {
    render();
    api.openCommunity(a.app);
    return;
  }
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
  dialog.classList.toggle("is-review", adding.step === "review" || adding.step === "community");
  dialog.replaceChildren(...(adding.step === "folder" || adding.step === "artifact" ? addFolder(adding) : adding.step === "git" ? addGit(adding)
    : adding.step === "community" ? addCommunity(adding) : addReview(adding)));
  // A new step starts at its top; a redraw of the same step (a switch flipped) keeps where the person had scrolled.
  if (newStep) dialog.scrollTop = 0;
  if (opening) {
    dialog.showModal();
    // Without preventScroll, focusing the review's pinned Add would scroll the dialog to its end.
    const first = adding.step === "git" || adding.step === "artifact" ? "input" : ".primary, .c-btn";
    // With focusVisible off, it shows no ring till a key is pressed.
    dialog.querySelector<HTMLElement>(first)?.focus({ preventScroll: true, focusVisible: false });
  }
  markScroll();
}

// The review's buttons stay at the bottom while its content scrolls; a line above them shows while content is under them.
function markScroll(): void {
  dialog.classList.toggle("is-under", dialog.scrollTop + dialog.clientHeight < dialog.scrollHeight - 1);
}
// A click on the dim area around the folder or git step closes it, as Cancel does. The review asks for Cancel, so a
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
  if (adding?.step === "folder" || adding?.step === "artifact" || adding?.step === "git") closeAdd();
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
  if (adding?.step === "folder" || adding?.step === "artifact" || (adding === undefined && section.kind === "microapps")) dropFolder(file);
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
// still the one shown. The text field is kept across redraws, so typing in it keeps its caret. It shows no address
// notice (ADR 0064). A review of a microapp the person lacks replaces the step until it is approved or cancelled. `shownAt` is when a link last put an invitation on screen, and a review's
// when it was drawn: Join, Enter in the name field and Add and join ignore a press sooner than SETTLE_MS after it, so a
// click meant for what was there before never acts on what a link just put there; both restart when the view is shown.
// `replaced` says a link replaced the invitation the person was looking at, and `replacing` that a link doing so is still
// being read, so a link right behind it replaces that one too.
interface JoinReview { staged: Staged; on: Set<string>; busy: boolean; error?: string; shownAt: number }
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
    shownAt: -SETTLE_MS, replaced: false, replacing: false };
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
  void joinNow(j, j.read.microapp.id, false);
}

// One join of the invitation on screen, pasted or from a link. `approved` is whether the microapp was added for this
// join.
async function joinNow(j: Joining, id: string, approved: boolean): Promise<void> {
  j.busy = true;
  render();
  let answer: JoinAnswer;
  try {
    answer = j.fromLink ? await api.sessions.joinPending(j.name, j.token ?? "") : await api.sessions.join(j.text, j.name);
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
    j.review = { staged, on: new Set(staged.asks.filter((a) => a.startOn).map((a) => a.key)), busy: false, shownAt: performance.now() };
  } else if (answer.ok) {
    // Settings closes, and the microapp's page opens in the session.
    api.openTab(id);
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
// join again, with the same name. A refusal after that shows on the step, where it can be corrected.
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
  await joinNow(j, r.staged.id, true);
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
  if (ok !== undefined) {
    // The microapp's name is the inviter's words, set as text; the relay's host is the one Lobby would connect to.
    out.push(group("What the invitation says",
      row(words(el("span", "s-said", ok.microapp.name), el("span", "c-tag", "Their words")), ok.have ? HAVE : LACK,
        el("span", "s-badge", ok.have ? "On this Mac" : "Not on this Mac")),
      row("Relay", el("span", "s-mono", ok.relayHost))));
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

// ---- Components ----

// One component: what it is for, its parts and their sizes, what it costs to run, who uses it, and Download or Delete.
function componentRow(c: ComponentItem): HTMLDivElement {
  const at = `component:${c.id}`;
  const pct = c.progress && c.progress.of > 0 ? Math.min(99, Math.floor((c.progress.bytes / c.progress.of) * 100)) : 0;
  // Only what is here or on its way is listed, so only a download in progress, or one that never finished, says so.
  const partial = c.state === "partial";
  const state = c.state === "downloading" ? status(`Downloading, ${pct}%`, "wait") : partial ? status("Not finished", "wait") : undefined;
  // The library stays while the other component is here or on its way.
  const others = components?.list.filter((x) => x.id !== c.id && (x.state === "ready" || x.state === "downloading")) ?? [];
  // Its name says what it does: the row gives only its size. The rest is in Lobby's sheet when a microapp asks for it.
  const detail = el("div", undefined, sizeOf(partial ? c.here : c.parts.reduce((n, p) => n + p.bytes, 0)));
  let act: HTMLButtonElement;
  if (c.state === "ready" || partial) {
    // The library goes with the last component that needs it.
    const frees = partial ? c.here : c.parts.reduce((n, p) => n + (p.shared && others.length > 0 ? 0 : p.bytes), 0);
    act = button("Delete", "ghost", at, () => {
      void confirmAsk(`Delete ${c.name}?`, `Frees ${sizeOf(frees)}. A microapp that needs it asks again before it is downloaded.`, "Delete", "danger solid").then((yes) => {
        if (yes) void attempt(at, async () => { const r = await api.components.remove(c.id); if (!r.ok) throw new Error(r.reason); await loadComponents(); });
      });
    });
  } else act = inert("Downloading…", "", at, true);
  // Named for what it does, then the model it runs, so the person can look it up.
  const model = c.parts.find((p) => !p.shared)?.name;
  const r = row(words(model ? `${c.name} (${model})` : c.name, state), detail, act);
  const failed = problemFor(at);
  if (failed) r.querySelector(".grow")!.append(failed);
  return r;
}

function renderComponents(): Node[] {
  const c = components;
  const head = heading("Components", "Models and libraries microapps downloaded with your approval.");
  if (c === undefined) return head;
  const here = c.list.filter((x) => x.state === "ready" || x.state === "partial" || x.state === "downloading");
  return [
    ...head,
    group(undefined, ...(here.length > 0 ? here.map(componentRow) : [emptyRow("Nothing downloaded yet.")])),
    group(undefined, showRow(`Total download ${sizeOf(c.bytes)} on this Mac`, undefined,
      "show-components", false, () => api.components.showFolder())),
  ];
}

async function loadComponents(): Promise<void> {
  try {
    components = await api.components.list();
  } catch {
    components = undefined;
  }
}

// ---- Updates ----

// When the feed last answered, in the words the other pages use.
function checkedWords(at: number | undefined): string | undefined {
  return at === undefined ? undefined : `Last checked ${ago(at)}.`;
}

// The version row: Lobby's version, where its updates stand, and the one button that fits.
function updateRow(u: UpdatesState): HTMLDivElement {
  const p = u.phase;
  const name = `Lobby ${u.version}`;
  const check = (disabled = false) => {
    const b = button("Check now", "", "check-update", () => {
      void attempt("updates", async () => {
        updates = await api.updates.check();
      });
    });
    b.disabled = disabled;
    return b;
  };
  // A refusal from the last click shows in place of the row's own line, until the next change.
  const detail = (line: string | undefined) => problemFor("updates") ?? line;
  switch (p.kind) {
    case "unavailable":
      // A newer release is out, but this copy can't install it (ADR 0074): the download is the person's.
      if (p.newer !== undefined) {
        return row(words(name, status(`Lobby ${p.newer} is out`, "on")), detail(p.reason),
          button("Download", "primary", "releases", () => void api.updates.openReleases().catch(() => undefined)));
      }
      return row(name, detail(p.watching === true ? p.reason + (u.checkedAt === undefined ? "" : ` ${checkedWords(u.checkedAt)}`) : p.reason),
        button("Download", "ghost", "releases", () => void api.updates.openReleases().catch(() => undefined)));
    case "checking":
      return row(words(name, status("Checking…", "wait")), detail(checkedWords(u.checkedAt)), check(true));
    case "downloading":
      return row(words(name, status("Downloading an update…", "wait")), detail("Lobby will ask you to restart when it's ready."), check(true));
    case "ready":
      return row(words(name, status(p.version === "" ? "Update ready" : `Lobby ${p.version} is ready`, "on")),
        detail("Restart Lobby to finish updating. A task Lobby is running stops when it restarts."),
        button("Restart to update", "", "install-update", () => {
          void attempt("updates", async () => {
            if (!(await api.updates.install())) throw new Error("The update isn't ready yet.");
          });
        }));
    case "up-to-date":
      return row(words(name, status("Up to date", "on")), detail(checkedWords(u.checkedAt)), check());
    case "failed":
      return row(words(name, status("Couldn't check", "")), detail(p.reason), check());
    default:
      return row(name, detail(checkedWords(u.checkedAt)), check());
  }
}

function renderUpdates(): Node[] {
  const u = updates;
  if (u === undefined) return [...heading("Updates"), group(undefined, row("Lobby couldn't read its update settings."))];
  const automatic = toggle("Check for updates automatically", u.automatic, "auto-update", (on) => {
    void attempt("updates", async () => {
      updates = await api.updates.setAutomatic(on);
    });
  }, u.phase.kind === "unavailable" && u.phase.watching !== true);
  const whatsNew = u.phase.kind === "ready" && u.phase.notes !== ""
    ? [row(u.phase.version === "" ? "The update" : `Lobby ${u.phase.version}`, u.phase.notes)] : [];
  return [
    ...heading("Updates"),
    group(undefined,
      updateRow(u),
      row("Check for updates automatically",
        // Said plainly next to the switch, as the product owner asked (issue #229).
        u.phase.kind === "unavailable" && u.phase.watching === true
          // A copy that can't update itself only reads the list of releases (ADR 0074).
          ? "Every few hours Lobby reads the list of its releases from GitHub, sending your network address, and tells you when a newer one is out. It downloads nothing. Nothing else is sent."
          : "Every few hours Lobby asks update.electronjs.org for a newer release, sending Lobby's version, your system and chip, and your network address. Nothing else is sent.",
        automatic)),
    group("What's new",
      ...whatsNew,
      row("Every release", "What changed in each version, and the installers to download.",
        button("Open", "ghost", "releases", () => void api.updates.openReleases().catch(() => undefined)))),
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
    general: renderGeneral, agents: renderAgents, microapps: microappPage.renderMicroapps, components: renderComponents, relay: renderRelay, shared: renderShared, privacy: renderPrivacy, updates: renderUpdates,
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
    [microapps, updateAllNow] = await Promise.all([api.microapps(), api.updateAllState().catch(() => ({}))]);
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
    root.style.setProperty("--lobby-board-bar-end", `${bar.end ?? 0}px`);
    root.classList.toggle("is-full-screen", bar.fullScreen);
    if (bar.panelWidth !== undefined) sidebarEdge.sync(setPanelWidth(bar.panelWidth));
  } finally {
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add("is-ready")));
  }
}

// ---- closing ----

// Home, an app's tab, the Community tab or Escape closes settings. Home always shows Home; Escape shows what was in
// front before. The gear only shows where you are: pressing it again keeps settings open.
const close = () => api.close();
const goHome = () => api.home();
const home = document.querySelector<HTMLElement>(".c-tab.home")!;

// The open apps' tabs after Home, with the Community and Docs tabs where the board has them when they are open, as
// Home's bar shows them and none in front: settings is. A tab brings its app, Community or Docs to the front and closes settings; an app's close
// button closes the app and settings stays, and so does Docs'. The Community tab's is there but unseen: it is closed
// from Home's bar.
const tabStrip = home.parentElement!;
const tabTemplate = document.querySelector<HTMLTemplateElement>(".x-apptab-template")!;
async function showTabs(): Promise<void> {
  const [tabs, communityPlace, docsPlace] = await Promise.all([api.tabs().catch(() => []), api.communityPlace().catch(() => null),
    api.docsPlace().catch(() => null)]);
  for (const old of tabStrip.querySelectorAll(":scope > .x-apptab, :scope > .x-pair")) old.remove();
  // A tab of the board's own, as wide here as in Home's bar, so its name does not move when settings opens (the
  // product owner, 2026-12-15). Docs' close button works here; Community's is kept only for its width.
  const own = (name: string, className: string, openIt: () => void, closeIt?: () => void) => {
    const tab = tabTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
    tab.classList.add(className);
    tab.title = name;
    tab.querySelector(".t")!.textContent = name;
    if (className === "x-commtab") tab.prepend(icon("globe"));   // its blue globe, as on Home's bar
    const x = tab.querySelector<HTMLElement>(".x")!;
    if (closeIt === undefined) {
      // Its close button stays, unseen and out of reach, so the tab keeps the width it has in Home's bar.
      for (const attribute of ["role", "tabindex", "aria-label", "title"]) x.removeAttribute(attribute);
      x.setAttribute("aria-hidden", "true");
    } else {
      x.setAttribute("aria-label", `Close ${name}`);
    }
    const acts: [HTMLElement, () => void][] = closeIt === undefined ? [[tab, openIt]] : [[tab, openIt], [x, closeIt]];
    for (const [node, act] of acts) {
      const go = (event: Event) => {
        event.stopPropagation();
        act();
      };
      node.addEventListener("click", go);
      node.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        go(event);
      });
    }
    tabStrip.append(tab);
  };
  // Each place counts the tabs before it after Home, the other of the two included and a split's two as two.
  const owns: [number, () => void][] = [];
  if (communityPlace !== null) owns.push([communityPlace, () => own("Community", "x-commtab", () => api.openCommunity())]);
  if (docsPlace !== null) owns.push([docsPlace, () => own("Docs", "x-docstab", () => api.openDocs(), () => api.closeDocs())]);
  owns.sort((a, b) => a[0] - b[0]);
  let drawn = 0;
  // Draws those whose place has come, or all that are left once the apps' tabs are drawn.
  const ownsDue = (all = false) => {
    while (owns.length > 0 && (all || owns[0]![0] <= drawn)) {
      owns.shift()![1]();
      drawn++;
    }
  };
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
    ownsDue();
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
      drawn += 2;
      k++;
    } else {
      tabStrip.append(make(t));
      drawn++;
    }
  }
  ownsDue(true);
}
api.onTabs(() => void showTabs());
home.addEventListener("click", goHome);
home.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    goHome();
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
    if (!adding.busy || adding.step !== "review") closeAdd();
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
  if (location.hash === "#updates") show({ kind: "updates" });
  const id = /^#microapp:([a-z0-9][a-z0-9-]{0,39})$/.exec(location.hash)?.[1];
  if (id !== undefined) show({ kind: "microapp", id });
  if (location.hash === "#join") void showJoin(true);
});
// A lobby: link came while settings was open: the join step replaces whatever was on screen (Task 101).
api.onJoinStep(() => void showJoin(true, invitationShown()));
api.onCommunityAdd((id) => {
  if (/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) void addFromCommunity(id);
});
api.onMakingAdd((id) => {
  if (/^[1-9][0-9]{0,8}$/.test(id)) void addMaking(id);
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
  side.parentElement!.append(sidebarEdge.edge);
  api.onPanelWidth((width) => sidebarEdge.sync(setPanelWidth(width)));
  const [h, m, g, l, u] = await Promise.all([
    api.harnessStatus().catch(() => [] as HarnessStatus[]),
    api.taskModel().catch(() => ""),
    api.general().catch(() => undefined),
    api.launcherStatus().catch(() => undefined),
    api.updates.state().catch(() => undefined),
    api.taskAgent().then((id) => { taskAgent = id; }, () => undefined),
    loadMicroapps(),
    loadBackups(),
    loadComponents(),
    loadShared(),
    chrome().catch(() => undefined),
  ]);
  harnesses = h;
  model = m;
  general = g;
  launcher = l;
  updates = u;
  if (ADD_FROM_HASH !== undefined) openAdd(ADD_FROM_HASH, false);
  if (COMMUNITY_FROM_HASH !== undefined) await addFromCommunity(COMMUNITY_FROM_HASH);
  if (MAKING_FROM_HASH !== undefined) await addMaking(MAKING_FROM_HASH);
  // Opened on the join step, it is filled in from a link before the view is shown.
  if (section.kind === "join") {
    joining = newJoining();
    await fillFromLink(joining);
  }
  render();
  // Whether an agent is installed can take a login shell to find out, so the tools' switches are drawn off until read.
  for (const id of HARNESS_IDS) {
    void api.agentStatus(id).then((st) => {
      operators.set(id, st);
      render();
    }, () => undefined);
  }
  followSessions();
  await showTabs();
  // Laid out with the real bar and every section filled: the view may be shown now, so nothing moves as it opens.
  api.ready();
  api.onHarnessStatus((all) => {
    harnesses = all;
    render();
    void loadBackups().then(render);
  });
  api.onUpdatesChange(() => {
    void api.updates.state().then((next) => {
      updates = next;
      render();
    }, () => undefined);
  });
  api.onMicroappsChange(() => {
    void Promise.all([loadMicroapps(), loadSessions(), loadComponents()]).then(() => render());
  });
  api.components.onChange(() => {
    void loadComponents().then(() => { if (section.kind === "components") render(); });
  });
  api.openedDays().then(({ last14 }) => {
    opened = last14;
    render();
  }).catch(() => undefined);
}

void start();

export {};
