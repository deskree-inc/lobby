// The settings page: a sidebar on the left (Agents, Microapps) and the chosen section on the
// right. Every word that came from outside Lobby (a status reason, the plan, a microapp's name, a path) is put on
// the page as text, never as markup. Nothing here decides anything: each change is a call the main process checks.
import type { HarnessStatus } from "../../shared/types";

type Weight = "normal" | "strong" | "strongest";
interface Permission { key: string; text: string; weight: Weight; on: boolean }
interface Folder { index: number; purpose: string; write: boolean; path?: string; on: boolean }
interface Remembered { argv: string[]; cwd: string; since: number }
interface Microapp {
  id: string; name: string; version: string; source: "shipped" | "folder" | "git" | "draft"; changedOnDisk: boolean;
  permissions: Permission[]; cap: number | null; startsInWindow: number; folders: Folder[]; alwaysRun: Remembered[];
  removable: boolean;
}
interface SettingsApi {
  harnessStatus(): Promise<HarnessStatus[]>;
  onHarnessStatus(cb: (all: HarnessStatus[]) => void): () => void;
  harnessPlan(id: string): Promise<string>;
  harnessConnect(id: string): Promise<HarnessStatus>;
  harnessDisconnect(id: string): Promise<HarnessStatus>;
  taskModel(): Promise<string>;
  setTaskModel(model: string): Promise<void>;
  openedDays(): Promise<{ last14: number }>;
  microapps(): Promise<Microapp[]>;
  setPermission(id: string, key: string, on: boolean): Promise<void>;
  setCap(id: string, cap: number | null): Promise<void>;
  chooseFolderFor(id: string, index: number): Promise<void>;
  forgetAlwaysRun(id: string, argv: string[]): Promise<void>;
  removeMicroapp(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  onMicroappsChange(cb: () => void): () => void;
  chrome(): Promise<{ barHeight: number; inset: number; fullScreen: boolean }>;
  onFullScreen(cb: (full: boolean) => void): () => void;
  close(): void;
}

const api = (window as unknown as { lobbySettings: SettingsApi }).lobbySettings;
const root = document.documentElement;
const side = document.querySelector<HTMLElement>(".s-side")!;
const content = document.querySelector<HTMLElement>(".s-content")!;

const HARNESS_NAMES: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor" };
const SOURCES: Record<Microapp["source"], string> = {
  shipped: "Comes with Lobby", folder: "Added from a folder", git: "Added from git", draft: "Made with your agent",
};
const AGENT_KEYS = new Set(["agent-read", "agent-act"]);
// Permissions whose words are short enough to be the row's only line.
const ONE_LINE = (key: string) => key === "camera" || key === "microphone" || key.startsWith("domain:") || key.startsWith("uses:");
// A confirm button ignores a click this soon after it appears: a click meant for something else lands on nothing.
const SETTLE_MS = 400;

type Section = { kind: "agents" } | { kind: "microapps" } | { kind: "microapp"; id: string };
let section: Section = { kind: "agents" };
let harnesses: HarnessStatus[] = [];
let model = "";
let microapps: Microapp[] = [];
let opened: number | undefined;
// Which harness's plan is open for the person to confirm, and what it says.
let confirming: { id: string; plan: string; shownAt: number } | undefined;
let removing: string | undefined;
// A refusal or failure to show beside the row it belongs to, until the next change.
let problem: { at: string; text: string } | undefined;

// ---- building blocks ----

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text: string, cls: string, key: string, onClick: (event: MouseEvent) => void): HTMLButtonElement {
  const b = el("button", `c-btn ${cls}`.trim(), text);
  b.type = "button";
  b.dataset.key = key;
  b.addEventListener("click", onClick);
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

function group(title: string | undefined, ...rows: Node[]): HTMLElement {
  const g = el("section", "s-group");
  if (title !== undefined) g.append(el("div", "c-sh", title));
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

function sideRow(text: string, current: boolean, key: string, go: () => void): HTMLButtonElement {
  const b = el("button", `c-row${current ? " on" : ""}`);
  b.type = "button";
  b.dataset.key = key;
  if (current) b.setAttribute("aria-current", "page");
  b.append(el("span", "grow", text));
  b.addEventListener("click", go);
  return b;
}

function renderSide(): void {
  const items: Node[] = [
    sideRow("Agents", section.kind === "agents", "side:agents", () => show({ kind: "agents" })),
    sideRow("Microapps", section.kind !== "agents", "side:microapps", () => show({ kind: "microapps" })),
  ];
  if (opened !== undefined) items.push(el("div", "foot", `Opened on ${opened} of the last 14 days`));
  side.replaceChildren(...items);
}

// ---- Agents ----

function statusOf(h: HarnessStatus): { word: string; cls: string; detail: string } {
  if (h.hooks === "receiving") {
    const when = h.lastHookEventAt === undefined ? "" : ` Last update ${ago(h.lastHookEventAt)}.`;
    return { word: "Connected", cls: "on", detail: when.trim() };
  }
  if (h.hooks === "installed-silent") return { word: "Connected", cls: "wait", detail: "Waiting for its first session." };
  if (!h.installed) return { word: "Not installed", cls: "", detail: "Install it on this Mac, then connect it here." };
  return { word: "Not connected", cls: "", detail: "" };
}

function harnessRows(h: HarnessStatus): Node[] {
  const name = HARNESS_NAMES[h.id] ?? h.id;
  const status = statusOf(h);
  const label = el("span", undefined, name);
  const badge = el("span", `s-status ${status.cls}`.trim());
  badge.append(el("span", "c-dot"), status.word);
  const words = [h.version, status.detail].filter((w) => w !== undefined && w !== "");
  const detail = words.length === 0 ? undefined : words.join(" · ");
  const acts: Node[] = [badge];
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
  }
  const r = row(label, detail, ...acts);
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

function modelRow(): Node {
  const input = el("input", "c-input s-input");
  input.type = "text";
  input.value = model;
  input.spellcheck = false;
  input.setAttribute("aria-label", "Task model");
  input.dataset.key = "model";
  const save = () => {
    const next = input.value.trim();
    if (next === model) return;
    void attempt("model", async () => {
      await api.setTaskModel(next);
      model = await api.taskModel();
    });
  };
  input.addEventListener("change", save);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") input.blur();
    if (event.key === "Escape") {
      input.value = model;
      input.blur();
      event.stopPropagation();
    }
  });
  const r = row("Task model", "The Claude model a microapp's tasks use, such as sonnet or opus.", input);
  const failed = problemFor("model");
  if (failed) r.querySelector(".grow")!.append(failed);
  return r;
}

function renderAgents(): Node[] {
  const rows = harnesses.flatMap(harnessRows);
  return [
    ...heading("Agents", "Connect an agent and Lobby shows you when one of its sessions needs you."),
    group(undefined, ...rows),
    group("Tasks", modelRow()),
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

function chevron(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "chev");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M6 3.5L10.5 8 6 12.5");
  svg.append(path);
  return svg;
}

function renderMicroapps(): Node[] {
  const head = heading("Microapps", "Choose what each microapp can do. A change applies right away.");
  if (microapps.length === 0) return [...head, el("p", "s-empty", "No microapps are installed.")];
  const rows = microapps.map((m) => {
    const r = row(m.name, summary(m), chevron());
    r.classList.add("is-link");
    r.tabIndex = 0;
    r.setAttribute("role", "link");
    r.dataset.key = `open:${m.id}`;
    const go = () => show({ kind: "microapp", id: m.id });
    r.addEventListener("click", go);
    r.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        go();
      }
    });
    return r;
  });
  return [...head, group(undefined, ...rows)];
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
    ? group("Permissions", row("Asks for nothing", "This microapp needs no permissions."))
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
      ? row(`Remove ${m.name}?`, "It leaves Home and this list.",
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
      : row(`Remove ${m.name}`, "Takes it off Home and out of Lobby.",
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
  if (section.kind === "agents") content.replaceChildren(...renderAgents());
  if (section.kind === "microapps") content.replaceChildren(...renderMicroapps());
  if (focused !== undefined) {
    const again = document.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`);
    again?.focus();
  }
}

function show(next: Section): void {
  section = next;
  confirming = undefined;
  removing = undefined;
  problem = undefined;
  render();
  content.scrollTop = 0;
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
home.addEventListener("click", close);
home.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    close();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (confirming !== undefined || removing !== undefined) {
    confirming = undefined;
    removing = undefined;
    render();
    return;
  }
  close();
});

// ---- start ----

async function start(): Promise<void> {
  const [h, m] = await Promise.all([
    api.harnessStatus().catch(() => [] as HarnessStatus[]),
    api.taskModel().catch(() => ""),
    loadMicroapps(),
    chrome().catch(() => undefined),
  ]);
  harnesses = h;
  model = m;
  render();
  api.onHarnessStatus((all) => {
    harnesses = all;
    render();
  });
  api.onMicroappsChange(() => {
    void loadMicroapps().then(render);
  });
  api.openedDays().then(({ last14 }) => {
    opened = last14;
    renderSide();
  }).catch(() => undefined);
}

void start();

export {};
