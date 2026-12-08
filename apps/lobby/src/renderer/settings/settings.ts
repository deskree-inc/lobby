// The settings page: a sidebar on the left (General, Agents, Microapps, Privacy, Updates) and the
// chosen section on the right. Every word that came from outside Lobby (a status reason, the plan, a microapp's name,
// a path) is put on the page as text, never as markup. Nothing here decides anything: each change is a call the main
// process checks. The parts with no backend yet show the sample values in samples.ts and change only this page.
import type { LauncherStatus } from "../../main/launcher";
import type { RelayCheck } from "../../main/sessions/relay-check";
import type { HarnessStatus, SharedSessionEntry } from "../../shared/types";
import { iconSvg, type IconName } from "../../shared/icons";
import { SAMPLES, type SampleHarness, type StartAs } from "./samples";

type Weight = "normal" | "strong" | "strongest";
interface Permission { key: string; text: string; weight: Weight; on: boolean }
interface Folder { index: number; purpose: string; write: boolean; path?: string; on: boolean }
interface Remembered { argv: string[]; cwd: string; since: number }
interface Microapp {
  id: string; name: string; version: string; source: "shipped" | "folder" | "git" | "draft"; changedOnDisk: boolean;
  permissions: Permission[]; cap: number | null; startsInWindow: number; folders: Folder[]; alwaysRun: Remembered[];
  removable: boolean;
}
type Theme = "system" | "light" | "dark";
interface General { openAtLogin: boolean; menuBar: boolean; sound: boolean; dockBadge: boolean; theme: Theme }
interface SettingsApi {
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
    backups(): Promise<string[]>;
    showBackups(): Promise<void>;
    showFolder(): Promise<void>;
  };
  microapps(): Promise<Microapp[]>;
  setPermission(id: string, key: string, on: boolean): Promise<void>;
  setCap(id: string, cap: number | null): Promise<void>;
  chooseFolderFor(id: string, index: number): Promise<void>;
  forgetAlwaysRun(id: string, argv: string[]): Promise<void>;
  removeMicroapp(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  sessions: { list(): Promise<SharedSessionEntry[]>; leave(microapp: string): Promise<void>; checkRelay(): Promise<RelayCheck> };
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
  close(): void;
}

const api = (window as unknown as { lobbySettings: SettingsApi }).lobbySettings;
const root = document.documentElement;
const side = document.querySelector<HTMLElement>(".s-side")!;
const content = document.querySelector<HTMLElement>(".s-content")!;

const HARNESS_NAMES: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor" };
const HARNESS_LOGOS: Record<string, string> = { "claude-code": "CC", codex: "CX", cursor: "CU" };
const HARNESS_MAKERS: Record<string, string> = { codex: "OpenAI" };
const SOURCES: Record<Microapp["source"], string> = {
  shipped: "Comes with Lobby", folder: "Added from a folder", git: "Added from git", draft: "Made with your agent",
};
const AGENT_KEYS = new Set(["agent-read", "agent-act"]);
// The theme as the Theme row names it, and the value each is saved as.
const THEMES = { System: "system", Light: "light", Dark: "dark" } as const satisfies Record<string, Theme>;
type ThemeName = keyof typeof THEMES;
// Claude Code's models as the menu names them, and the id each is saved as.
const CLAUDE_MODELS: Record<string, string> = { Sonnet: "sonnet", Opus: "opus", Haiku: "haiku" };
const TASK_HARNESS = "Claude Code"; // the one agent tasks really run on; the others in the menu are samples
// Permissions whose words are short enough to be the row's only line.
const ONE_LINE = (key: string) => key === "camera" || key === "microphone" || key.startsWith("domain:") || key.startsWith("uses:");
// A confirm button ignores a click this soon after it appears: a click meant for something else lands on nothing.
const SETTLE_MS = 400;
// The line the launcher's note ends with when its folder is not on the PATH, shown in a block of its own.
const PROFILE_LINE = 'export PATH="$HOME/.local/bin:$PATH"';
// How often the sessions open now are read again, only while Shared sessions is on screen. list() reads Lobby's own
// state and contacts no relay.
const LIST_MS = 1_000;

type Page = "general" | "agents" | "microapps" | "shared" | "privacy" | "updates";
type Section = { kind: Page } | { kind: "microapp"; id: string };
// Settings opens on General, or on Microapps when Home's add menu asked for it (lobby-app://settings/#microapps). It opens
// on Shared sessions at #shared, which nothing in Lobby sets while that section is out of the sidebar.
let section: Section = { kind: location.hash === "#microapps" ? "microapps" : location.hash === "#shared" ? "shared" : "general" };
let harnesses: HarnessStatus[] = [];
let model = "";
let microapps: Microapp[] = [];
let opened: number | undefined;
// The general settings as last saved, or undefined when they could not be read.
let general: General | undefined;
// The lobby command as the launcher last reported it, or undefined when it could not be read.
let launcher: LauncherStatus | undefined;
// Which harness's plan is open for the person to confirm, and what it says.
let confirming: { id: string; plan: string; shownAt: number } | undefined;
let removing: string | undefined;
// Which of the Privacy page's Clears is asking.
let clearing: "sessions" | "opens" | undefined;
// The agent settings backups that exist, once known.
let backups: string[] | undefined;
// A refusal or failure to show beside the row it belongs to, until the next change.
let problem: { at: string; text: string } | undefined;
// Whether the Model and effort menu is open.
let picking = false;
// The relay's last check in this page's life, "checking" while one runs. Nothing checks until the person clicks.
let relayCheck: RelayCheck | "checking" | undefined;
// The sessions open now as list() last gave them, which one's End is asking, and the timer that reads them again.
let openNow: SharedSessionEntry[] = [];
let ending: string | undefined;
let listTimer: ReturnType<typeof setInterval> | undefined;
let listing = false;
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

const CHEVRON_RIGHT: IconName = "chevron-right";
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

function sampleInput(label: string, value: string, cls: string, key: string, set: (v: string) => void): HTMLInputElement {
  const input = el("input", `c-input s-input ${cls}`.trim());
  input.type = "text";
  input.value = value;
  input.spellcheck = false;
  input.setAttribute("aria-label", label);
  input.dataset.key = key;
  input.addEventListener("input", () => set(input.value));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") input.blur();
  });
  return input;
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

function logo(text: string): HTMLElement {
  return el("span", "s-logo", text);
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
  // Shared sessions is hidden until they are built (the product owner, 2026-12-04). Its Relay line and Open now list are
  // real (Task 115); every other control on it is still a sample. renderShared stays, to show again with its final
  // name: { kind: "shared", name: …, icon: "users" }.
  { kind: "privacy", name: "Privacy", icon: "lock" },
  { kind: "updates", name: "Updates", icon: "arrow-down-to-line" },
];

function renderSide(): void {
  const here: Page = section.kind === "microapp" ? "microapps" : section.kind;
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
function generalToggle(label: string, key: string, name: "openAtLogin" | "menuBar" | "sound" | "dockBadge"): HTMLButtonElement {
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
  const label = el("span");
  label.append(el("span", "s-mono", "lobby"), " command");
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
    detail.append("Make and check microapps from Terminal.");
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
  const maker = HARNESS_MAKERS[h.id] === undefined ? undefined : el("span", "s-faint", HARNESS_MAKERS[h.id]);
  const acts: Node[] = [];
  const connected = h.hooks !== "not-installed";
  if (connected) {
    acts.push(button("Disconnect", "ghost", `disconnect:${h.id}`, () => {
      void attempt(`harness:${h.id}`, async () => {
        confirming = undefined;
        await api.harnessDisconnect(h.id);
        harnesses = await api.harnessStatus();
      });
    }));
  } else if (h.installed && confirming?.id !== h.id) {
    acts.push(button("Connect…", "", `connect:${h.id}`, () => {
      void attempt(`harness:${h.id}`, async () => {
        const plan = await api.harnessPlan(h.id);
        confirming = { id: h.id, plan, shownAt: performance.now() };
      });
    }));
  } else if (!h.installed) {
    acts.push(inert("Connect…", "", `connect:${h.id}`, true));
  }
  const r = row(words(name, maker, state.word === "" ? undefined : status(state.word, state.cls)), state.detail === "" ? undefined : state.detail, ...acts);
  r.dataset.harness = h.id;
  r.prepend(logo(HARNESS_LOGOS[h.id] ?? initials(name)));
  const reason = h.reason === undefined ? undefined : el("div", "d s-error", h.reason);
  const failed = problemFor(`harness:${h.id}`);
  for (const extra of [reason, failed]) if (extra) r.querySelector(".grow")!.append(extra);
  const out: Node[] = [r];

  if (confirming?.id === h.id) {
    const panel = el("div", "s-confirm");
    panel.append(el("div", "d", `Lobby will add its hooks to ${name}'s settings. Here is exactly what changes:`));
    panel.append(el("pre", "s-mono", confirming.plan));
    const acts2 = el("div", "acts");
    const shownAt = confirming.shownAt;
    acts2.append(
      button("Cancel", "ghost", `cancel:${h.id}`, () => {
        confirming = undefined;
        render();
      }),
      button(`Connect ${name}`, "primary", `confirm:${h.id}`, (event) => {
        if (event.timeStamp - shownAt < SETTLE_MS) return;
        void attempt(`harness:${h.id}`, async () => {
          confirming = undefined;
          await api.harnessConnect(h.id);
          harnesses = await api.harnessStatus();
        });
      }),
    );
    panel.append(acts2);
    out.push(panel);
  }
  return out;
}

// A harness Lobby can't connect yet, as the mockup shows it. Its button does nothing.
function sampleHarnessRow(s: SampleHarness): Node {
  const maker = s.maker === undefined ? undefined : el("span", "s-faint", s.maker);
  const action = inert(s.action, s.action === "Disconnect" ? "ghost" : "", `sample-harness:${s.id}`, s.disabled === true);
  const r = row(words(s.name, maker, s.status === "" ? undefined : status(s.status, s.cls)), s.detail || undefined, action);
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

function closePick(): void {
  picking = false;
  render();
  document.querySelector<HTMLElement>('[data-key="pick"]')?.focus();
}

function menuItem(kind: "model" | "effort", name: string, on: boolean, choose: () => void): HTMLButtonElement {
  const mi = el("button", `mi${on ? " on" : ""}`);
  mi.type = "button";
  mi.setAttribute("role", "menuitemradio");
  mi.setAttribute("aria-checked", String(on));
  mi.dataset.key = `${kind}:${kind === "model" ? (CLAUDE_MODELS[name] ?? name) : name}`;
  mi.append(on ? icon(TICK) : el("span", "s-tick-space"), el("span", undefined, name));
  mi.addEventListener("click", choose);
  return mi;
}

function pickRow(): Node {
  const wrap = el("div", "s-pick");
  const b = el("button", `c-selector outline${picking ? " on" : ""}`);
  b.type = "button";
  b.dataset.key = "pick";
  b.setAttribute("aria-haspopup", "menu");
  b.setAttribute("aria-expanded", String(picking));
  b.setAttribute("aria-label", "Model and effort");
  b.append(el("span", undefined, `${modelName()} · ${mock.agents.effort}`), icon(CHEVRON_DOWN, "ic chev"));
  b.addEventListener("click", (event) => {
    event.stopPropagation();
    picking = !picking;
    render();
    if (picking) document.querySelector<HTMLElement>(".s-pick .mi.on")?.focus();
  });
  wrap.append(b);
  if (picking) {
    const menu = el("div", "c-menu");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Model and effort");
    const current = modelName();
    menu.append(
      el("div", "mh", "Model"),
      ...(mock.agents.models[mock.agents.taskAgent] ?? []).map((name) => menuItem("model", name, name === current, () => chooseModel(name))),
      el("hr"),
      el("div", "mh", "Effort"),
      ...mock.agents.efforts.map((e) => menuItem("effort", e, e === mock.agents.effort, () => {
        mock.agents.effort = e;
        closePick();
      })),
    );
    menu.addEventListener("click", (event) => event.stopPropagation());
    menu.addEventListener("keydown", (event) => {
      const items = [...menu.querySelectorAll<HTMLElement>(".mi")];
      const at = items.indexOf(document.activeElement as HTMLElement);
      const moves: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 };
      const to = moves[event.key];
      if (to === undefined) return;
      event.preventDefault();
      items[(to + items.length) % items.length]?.focus();
    });
    wrap.append(menu);
  }
  const r = row("Model and effort", undefined, wrap);
  const failed = problemFor("model");
  if (failed) r.querySelector(".grow")!.append(failed);
  return r;
}

// A native select, with its chevron drawn here: the page's policy refuses the data: image components.css uses.
function agentSelect(): HTMLElement {
  const select = el("select", "c-select s-select");
  select.setAttribute("aria-label", "Agent");
  select.dataset.key = "task-agent";
  for (const name of mock.agents.taskAgents) {
    const o = el("option", undefined, name);
    o.value = name;
    select.append(o);
  }
  select.value = mock.agents.taskAgent;
  select.addEventListener("change", () => {
    mock.agents.taskAgent = select.value;
    render();
  });
  const wrap = el("span", "s-select-wrap");
  wrap.append(select, icon(CHEVRON_DOWN, "ic chev"));
  return wrap;
}

function renderAgents(): Node[] {
  const a = mock.agents;
  return [
    ...heading("Agents"),
    group("Connected agents", ...harnesses.flatMap(harnessRows),
      ...a.harnesses.filter((x) => !harnesses.some((h) => h.id === x.id)).map(sampleHarnessRow)),
    group("Agents that can open apps and arrange Home", ...a.operators.map((o) =>
      row(o.name, undefined, sampleToggle(o.name, o.on, `operate:${o.key}`, (on) => (o.on = on))))),
    group("Tasks started in Lobby",
      row("Agent", undefined, agentSelect()),
      pickRow(),
      row("New tasks start as", undefined,
        segmented<StartAs>("New tasks start as", ["Read-only", "Can change files"], a.startAs, "start-as", (v) => (a.startAs = v)))),
  ];
}

// ---- Microapps ----

function permissionLabel(key: string, m: Microapp): string {
  if (key.startsWith("folder:")) {
    const folder = m.folders.find((f) => `folder:${f.index}` === key);
    return folder ? `Folder: ${folder.purpose}` : "A folder";
  }
  const named: Record<string, string> = {
    sessions: "Your agent sessions",
    "agent-read": "Agent tasks that read",
    "agent-act": "Agent tasks that change files",
    commands: "Run programs",
    "outside-tools": "Tools for outside sessions",
  };
  return named[key] ?? key;
}

function summary(m: Microapp): string {
  if (m.changedOnDisk) return "Changed on disk. Review it before it runs again.";
  const total = m.permissions.length;
  if (total === 0) return "Asks for nothing.";
  const on = m.permissions.filter((p) => p.on).length;
  if (on === total) return total === 1 ? "Its one permission is on." : `All ${total} permissions on.`;
  if (on === 0) return total === 1 ? "Its one permission is off." : `All ${total} permissions off.`;
  return `${on} of ${total} permissions on.`;
}

// Two letters for a microapp's tile: its first two words' first letters, or its first two letters.
function initials(name: string): string {
  const first = name.trim().split(/\s+/).map((w) => Array.from(w)[0] ?? "").join("");
  const letters = Array.from(first);
  if (letters.length < 2) letters.push(Array.from(name.trim())[1] ?? "");
  return letters.slice(0, 2).join("").toUpperCase() || "?";
}

function renderMicroapps(): Node[] {
  // Only the microapps installed (the product owner, 2026-12-04): adding one starts from Home's + menu.
  const out: Node[] = [...heading("Microapps")];
  if (microapps.length === 0) return [...out, el("p", "s-empty", "No microapps are installed.")];
  const rows = microapps.map((m) => {
    const r = row(m.name, `${summary(m)} ${SOURCES[m.source]}.`, icon(CHEVRON_RIGHT, "chev"));
    r.prepend(logo(initials(m.name)));
    r.classList.add("is-link");
    r.tabIndex = 0;
    r.setAttribute("role", "link");
    r.dataset.key = `open:${m.id}`;
    activates(r, () => show({ kind: "microapp", id: m.id }));
    return r;
  });
  return [...out, group(`Installed · ${microapps.length}`, ...rows)];
}

function permissionRow(m: Microapp, p: Permission): Node {
  const label = permissionLabel(p.key, m);
  const at = `perm:${m.id}:${p.key}`;
  const folder = p.key.startsWith("folder:") ? m.folders.find((f) => `folder:${f.index}` === p.key) : undefined;
  const set = (on: boolean) => void attempt(at, () => api.setPermission(m.id, p.key, on));
  let r: HTMLElement;
  if (folder) {
    const detail = folder.path === undefined ? "No folder chosen yet." : folder.path;
    const choose = button(folder.path === undefined ? "Choose…" : "Change…", "ghost", `choose:${m.id}:${folder.index}`,
      () => void attempt(at, () => api.chooseFolderFor(m.id, folder.index)));
    r = row(label, detail, choose, toggle(label, p.on, `switch:${m.id}:${p.key}`, set, folder.path === undefined));
  } else if (ONE_LINE(p.key)) {
    // Its words already say it all: "Use the camera.", "Connect to api.example.com."
    const text = p.text.replace(/\.$/, "");
    r = row(text, undefined, toggle(text, p.on, `switch:${m.id}:${p.key}`, set));
  } else {
    r = row(label, p.text, toggle(label, p.on, `switch:${m.id}:${p.key}`, set));
  }
  const failed = problemFor(at);
  if (failed) r.querySelector(".grow")!.append(failed);
  return r;
}

function capRow(m: Microapp): Node {
  const at = `cap:${m.id}`;
  const input = el("input", "c-input s-input is-number");
  input.type = "number";
  input.min = "1";
  input.max = "100";
  input.placeholder = "No limit";
  input.value = m.cap === null ? "" : String(m.cap);
  input.setAttribute("aria-label", "Tasks an hour");
  input.dataset.key = at;
  input.addEventListener("change", () => {
    const text = input.value.trim();
    const cap = text === "" ? null : Number(text);
    void attempt(at, () => api.setCap(m.id, cap));
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") input.blur();
  });
  const started = m.startsInWindow === 1 ? "1 started in the last hour." : `${m.startsInWindow} started in the last hour.`;
  const r = row("Tasks an hour", `Leave empty for no limit. ${started}`, input);
  const failed = problemFor(at);
  if (failed) r.querySelector(".grow")!.append(failed);
  return r;
}

function renderMicroapp(m: Microapp): Node[] {
  const crumbs = el("nav", "c-crumbs");
  crumbs.setAttribute("aria-label", "Breadcrumb");
  const back = el("button", undefined, "Microapps");
  back.type = "button";
  back.dataset.key = "crumb:microapps";
  back.addEventListener("click", () => show({ kind: "microapps" }));
  crumbs.append(back, el("span", "sep", "/"), el("span", "cur", m.name));

  const out: Node[] = [crumbs, ...heading(m.name, `${m.version} · ${SOURCES[m.source]}`)];
  if (m.changedOnDisk) {
    out.push(el("div", "c-callout warning", "This microapp changed on disk. Lobby won't run it until you review it again."));
    return out;
  }
  out.push(m.permissions.length === 0
    ? group("Permissions", row("Needs no permissions"))
    : group("Permissions", ...m.permissions.map((p) => permissionRow(m, p))));
  if (m.permissions.some((p) => AGENT_KEYS.has(p.key))) out.push(group("Agent tasks", capRow(m)));
  if (m.alwaysRun.length > 0) {
    out.push(group("Programs it runs without asking", ...m.alwaysRun.map((c) => {
      const at = `forget:${m.id}:${c.argv.join("\u0000")}`;
      const r = row(el("span", "s-mono", c.argv.join(" ")), `In ${c.cwd}`,
        button("Forget", "ghost", at, () => void attempt(at, () => api.forgetAlwaysRun(m.id, c.argv))));
      const failed = problemFor(at);
      if (failed) r.querySelector(".grow")!.append(failed);
      return r;
    })));
  }
  if (m.removable) {
    const at = `remove:${m.id}`;
    const r = removing === m.id
      ? row(`Remove ${m.name}?`, "It comes off Home and out of Lobby.",
        button("Cancel", "ghost", `cancel-remove:${m.id}`, () => {
          removing = undefined;
          render();
        }),
        button("Remove", "danger", `confirm-remove:${m.id}`, () => void attempt(at, async () => {
          const answer = await api.removeMicroapp(m.id);
          if (!answer.ok) throw new Error(answer.reason);
          removing = undefined;
          section = { kind: "microapps" };
          microapps = await api.microapps();
        })))
      : row(`Remove ${m.name}`, undefined,
        button("Remove…", "danger", at, () => {
          removing = m.id;
          render();
        }));
    const failed = problemFor(at);
    if (failed) r.querySelector(".grow")!.append(failed);
    const g = group(undefined, r);
    g.classList.add("s-danger");
    out.push(g);
  }
  return out;
}

// ---- Shared sessions ----

function choice(label: string, detail: string, on: boolean, key: string, choose: () => void): HTMLElement {
  const c = el("div", "choice");
  c.setAttribute("role", "radio");
  c.setAttribute("aria-checked", String(on));
  c.tabIndex = 0;
  c.dataset.key = key;
  const text = el("span");
  text.append(el("span", "l", label), el("div", "d", detail));
  c.append(el("span", `c-radio${on ? " on" : ""}`), text);
  activates(c, () => {
    choose();
    render();
  });
  return c;
}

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

// The relay's Reachable line. It checks only on the person's click; the reason shown is Lobby's own words.
function relayLine(): Node {
  const at = "check-relay";
  const c = relayCheck;
  const word = c === undefined ? status("Not checked", "")
    : c === "checking" ? status("Checking…", "wait")
    : c.reachable ? status("Reachable", "on") : status("Not reachable", "");
  const detail = c === undefined || c === "checking" ? undefined : c.reachable ? `Checked ${ago(Date.parse(c.at))} · ${c.ms} ms.` : c.reason;
  const check = button("Check again", "ghost", at, () => {
    const before = relayCheck;
    relayCheck = "checking";
    render();
    void attempt(at, async () => {
      try {
        relayCheck = await api.sessions.checkRelay();
      } catch (error) {
        relayCheck = before;
        throw error;
      }
    });
  });
  check.disabled = c === "checking";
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

function renderShared(): Node[] {
  const s = mock.shared;
  const relay = el("div", "x-set top");
  const choices = el("div", "grow choices s-choices");
  choices.setAttribute("role", "radiogroup");
  choices.setAttribute("aria-label", "Relay");
  choices.append(
    choice("Main relay", "Run by the Lobby project. Free, with usage limits.", s.relay === "main", "relay:main", () => (s.relay = "main")),
    choice("My own relay", "Run by you or your team.", s.relay === "own", "relay:own", () => (s.relay = "own")),
  );
  if (s.relay === "own") {
    const sub = el("div", "s-sub");
    sub.append(
      subLine("Address", sampleInput("Relay address", s.ownAddress, "is-wide s-mono", "relay-address", (v) => (s.ownAddress = v))),
      subLine("Access key", el("span", "s-muted", "Set"), inert("Change…", "ghost", "relay-key")),
    );
    choices.append(sub);
  }
  relay.append(choices);
  return [
    ...heading("Shared sessions", "Lobby contacts the relay only when you start or join a session, or check it here."),
    group(undefined,
      row("Your name", "Shown to others in a session.", sampleInput("Your name", s.name, "is-name", "your-name", (v) => (s.name = v)))),
    group("Relay", relay, relayLine()),
    group("Connection",
      row("Stay on the relay", "Slower, but others never see your IP address.",
        sampleToggle("Stay on the relay", s.stayOnRelay, "stay-on-relay", (on) => (s.stayOnRelay = on))),
      row("Address discovery", "A STUN server that helps Macs connect directly. Leave empty to use none.",
        sampleInput("Address discovery", s.discovery, "is-wide s-mono", "discovery", (v) => (s.discovery = v)))),
    group("Invitations",
      row("Join with an invitation", undefined, inert("Paste invitation…", "", "paste-invitation")),
      row("Open invitation links in Lobby", undefined,
        sampleToggle("Open invitation links in Lobby", s.openLinks, "open-links", (on) => (s.openLinks = on)))),
    group("Open now", ...sessionRows()),
  ];
}

// ---- Privacy ----

// A Clear asks once, as Remove does: the row becomes the question, and only its own Clear acts.
function clearRow(what: "sessions" | "opens", label: string, detail: string, question: string, answer: string,
  act: () => Promise<void>): HTMLDivElement {
  const at = `clear-${what}`;
  const r = clearing === what
    ? row(question, answer,
      button("Cancel", "ghost", `cancel-${at}`, () => {
        clearing = undefined;
        render();
      }),
      button("Clear", "danger", `confirm-${at}`, () => void attempt(at, async () => {
        await act();
        clearing = undefined;
      })))
    : row(label, detail,
      button("Clear", "ghost", at, () => {
        clearing = what;
        render();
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

function renderPrivacy(): Node[] {
  const days = opened === undefined ? "Opened on … of the last 14 days" : `Opened on ${opened} of the last 14 days`;
  const opens = clearRow("opens", days, "Only the count, nothing else. It shows whether Lobby is worth keeping.",
    "Clear the opens count?", "The count starts again from zero.", async () => {
      await api.privacy.clearOpens();
      opened = (await api.openedDays()).last14;
    });
  opens.dataset.key = "opened";
  const none = backups !== undefined && backups.length === 0;
  return [
    ...heading("Privacy", "Everything stays on this Mac. Lobby sends no usage data."),
    group("What Lobby keeps",
      clearRow("sessions", "Session list", "Each session's folder, status and waiting tool. Never your prompts.",
        "Clear the session list?",
        "Lobby forgets the sessions it shows. Your agents keep them, and a running session comes back with its next event.",
        () => api.privacy.clearSessions()),
      opens,
      showRow("Agent settings backups", none
        ? "None yet. Lobby saves one the first time it changes an agent's settings file."
        : "Each agent's settings file from before Lobby connected.",
      "show-backups", backups === undefined || none, () => api.privacy.showBackups())),
    group("Where it lives",
      showRow(el("span", "s-mono", mock.privacy.folder), undefined, "show-folder", false, () => api.privacy.showFolder())),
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
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.key;
  renderSide();
  if (section.kind === "microapp") {
    const id = section.id;
    const m = microapps.find((x) => x.id === id);
    if (m === undefined) section = { kind: "microapps" };
    else content.replaceChildren(...renderMicroapp(m));
  }
  if (section.kind !== "agents") picking = false;
  const pages: Record<Page, () => Node[]> = {
    general: renderGeneral, agents: renderAgents, microapps: renderMicroapps, shared: renderShared, privacy: renderPrivacy, updates: renderUpdates,
  };
  if (section.kind !== "microapp") content.replaceChildren(...pages[section.kind]());
  if (focused !== undefined) {
    const again = document.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`);
    again?.focus();
  }
}

function show(next: Section): void {
  section = next;
  confirming = undefined;
  removing = undefined;
  ending = undefined;
  clearing = undefined;
  problem = undefined;
  picking = false;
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

const close = () => api.close();
document.querySelector<HTMLButtonElement>(".close")!.addEventListener("click", close);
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
  if (picking) {
    closePick();
    return;
  }
  if (confirming !== undefined || removing !== undefined || ending !== undefined || clearing !== undefined) {
    confirming = undefined;
    removing = undefined;
    ending = undefined;
    clearing = undefined;
    render();
    return;
  }
  close();
});
document.addEventListener("visibilitychange", followSessions);
// A hash change keeps the document, and its frame: #shared shows Shared sessions.
window.addEventListener("hashchange", () => {
  if (location.hash === "#shared") show({ kind: "shared" });
});
// A click anywhere but the menu puts the Model and effort menu away.
document.addEventListener("click", () => {
  if (!picking) return;
  picking = false;
  render();
});

// ---- start ----

// On screen (it may have been made ahead, hidden): it fades in from here (settings.css). The style is read first so the
// fade starts from nothing.
api.onShown(() => {
  void getComputedStyle(document.body).opacity;
  root.classList.add("is-shown");
});

async function start(): Promise<void> {
  const [h, m, g, l] = await Promise.all([
    api.harnessStatus().catch(() => [] as HarnessStatus[]),
    api.taskModel().catch(() => ""),
    api.general().catch(() => undefined),
    api.launcherStatus().catch(() => undefined),
    loadMicroapps(),
    loadBackups(),
    chrome().catch(() => undefined),
  ]);
  harnesses = h;
  model = m;
  general = g;
  launcher = l;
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
