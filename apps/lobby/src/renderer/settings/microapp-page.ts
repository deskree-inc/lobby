// The Microapps section of settings: the installed list, each microapp's own page, and the review of an update. Every
// word that came from a microapp (its name, description, version, a path, a tool's name, a finding, a refusal) is put on
// the page as text, never as markup. Nothing here decides anything: each change is a call the main process checks. It
// gets the page's building blocks from settings.ts, which it never imports: that file starts the page when loaded.
import { updateAllWords, type UpdateAllState } from "../../shared/update-all";
import { usageText, type Usage } from "./usage";
import type { IconName } from "../../shared/icons";

export type Weight = "normal" | "strong" | "strongest";
interface Permission { key: string; label: string; text: string; weight: Weight; on: boolean }
interface Folder { index: number; purpose: string; write: boolean; path?: string; on: boolean }
interface Remembered { argv: string[]; cwd: string; since: number }
export interface Microapp {
  id: string; name: string; version: string; source: "shipped" | "folder" | "git" | "draft" | "session" | "artifact"; changedOnDisk: boolean;
  permissions: Permission[]; cap: number | null; startsInWindow: number; folders: Folder[]; alwaysRun: Remembered[];
  removable: boolean;
  opens?: true;                                         // it has a page to open
  hasIcon?: true;                                       // served at /_icons/<id>
  mixed?: string;                                       // decision 7's warning, when it declares the switches it names
  update?: string;                                      // a newer version Community lists for it (ADR 0074)
}
// A microapp under review, as the importer stages it (src/main/microapps/importer.ts). One with a refusal cannot be
// added, and the dialog shows why on the step it came from instead of a review. An update says what changed.
export interface Staged {
  token: string; id: string; name: string; version: string; description: string;
  source: { kind: string; path?: string; url?: string; commit?: string; subfolder?: string };
  heading: string;
  asks: { key: string; label: string; text: string; weight: Weight; startOn: boolean }[];
  findings: { level: "error" | "warning"; code: string; message: string }[];
  bytes?: number;
  hasIcon?: true;
  upToDate?: true;
  notes?: string[];
  refusal?: string; private?: true;
  ownSessionControls?: true;
  update?: { fromVersion: string; added: string[]; removed: string[]; toolsChanged: string[]; needsApproval: boolean;
    sessionControls?: "added" | "removed" };
}
// The microapp calls on window.lobbySettings (Task 63).
export interface MicroappApi {
  microapps(): Promise<Microapp[]>;
  setPermission(id: string, key: string, on: boolean): Promise<void>;
  setCap(id: string, cap: number | null): Promise<void>;
  chooseFolderFor(id: string, index: number): Promise<void>;
  forgetAlwaysRun(id: string, argv: string[]): Promise<void>;
  removeMicroapp(id: string): Promise<{ ok: true } | { ok: false; reason: string }>;
  checkForUpdate(id: string): Promise<Staged>;
  openTab(id: string): void;
  updateAll(): Promise<void>;
  updateAllState(): Promise<UpdateAllState>;
  approveImport(token: string, on: string[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  discardImport(token: string): Promise<void>;
  usage(): Promise<Usage[]>;
}
// What the page needs from settings.ts.
export interface PageKit {
  api: MicroappApi;
  microapps(): Microapp[];
  // Where Update all is, as main last said with the list (it runs in main, ADR 0078).
  updateAllState(): UpdateAllState;
  reload(): Promise<void>;
  render(): void;
  show(next: { kind: "microapps" } | { kind: "microapp"; id: string }): void;
  attempt(at: string, fn: () => Promise<unknown>): Promise<void>;
  problemFor(at: string): Node | undefined;
  settleMs: number;
  el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K];
  icon(name: IconName, cls?: string): SVGSVGElement;
  button(text: string, cls: string, key: string, onClick: (event: MouseEvent) => void): HTMLButtonElement;
  toggle(label: string, on: boolean, key: string, onChange: (on: boolean) => void, disabled?: boolean): HTMLButtonElement;
  row(label: string | Node, detail?: string | Node, ...acts: Node[]): HTMLDivElement;
  group(title: string | undefined, ...rows: Node[]): HTMLElement;
  heading(title: string, lead?: string): Node[];
  emptyRow(text: string): HTMLDivElement;
  activates(node: HTMLElement, go: () => void): void;
  logo(text: string): HTMLElement;
  appLogo(name: string, src: string | undefined): HTMLElement;
  spinner(): SVGSVGElement;
  initials(name: string): string;
  commandLine(argv: string[]): string;
  permissionTitle(label: string, weight: Weight): string | HTMLElement;
  completesMix(isOn: (key: string) => boolean, key: string): boolean;
  confirmAsk(question: string, detail: string, yesText: string, yesCls: string): Promise<boolean>;
  confirmTurnOn(label: string, warning: string): Promise<boolean>;
  addWays(): HTMLElement;
  docsLink(): HTMLElement;
  generalToggle(label: string, key: string, name: "githubLogin"): HTMLButtonElement;
}

// What removing deletes (importer.ts removeMarked), and what is left after, by where the app came from.
const REMOVE_GONE = "Lobby stops anything it's running and deletes its files, saved data and permissions.";
const REMOVE_WORDS: Record<Microapp["source"], string> = {
  shipped: REMOVE_GONE,
  folder: `${REMOVE_GONE} The folder you added it from stays as it is.`,
  git: `${REMOVE_GONE} You can add it again from its git address.`,
  draft: REMOVE_GONE,
  session: REMOVE_GONE,
  artifact: `${REMOVE_GONE} The file you made it from stays as it is.`,
};

// Where a microapp came from, said only for one the person added; one that comes with Lobby shows its version alone.
const SOURCES: Record<Microapp["source"], string | undefined> = {
  shipped: undefined, folder: "Added from a folder", git: "Added from git", draft: "Made with your agent", session: undefined, artifact: "Made from a Claude artifact",
};
// The switch for the person's GitHub login, a general setting saved in general.json.
const GITHUB_LOGIN = "Use my GitHub login";
const GITHUB_LOGIN_DETAIL = "Private github.com repositories you can read can be added and updated, through GitHub's gh command. Lobby never sees or stores your token.";
// Only these sources can be staged again from where they came from; the importer refuses the others.
const UPDATABLE = new Set<Microapp["source"]>(["folder", "git", "artifact"]);
const AGENT_KEYS = new Set(["agent-read", "agent-act", "agent-projects"]);
// Permissions whose words are short enough to be the row's only line.
// A domain and another microapp's tools are said in their label alone: "Connect to api.example.com".
export const ONE_LINE = (key: string) => key.startsWith("domain:") || key.startsWith("uses:");
export const TAGS: Partial<Record<Weight, string>> = { strong: "Strong", strongest: "Strongest" };
// "sessionControls": "page" (ADR 0052), shown as one row beside the asks in every review.
export const OWN_CONTROLS = "Shows its own session controls";
export const OWN_CONTROLS_DETAIL = "Lobby's bar hides its session button while its page is open.";

// Where the staged copy came from: a folder's path, or a git address at its commit.
export function from(source: Staged["source"]): string {
  if (source.kind === "git") {
    return `${source.url ?? ""}${source.commit === undefined ? "" : ` at ${source.commit}`}${source.subfolder ? ` · ${source.subfolder}` : ""}`;
  }
  return source.path ?? "";
}

export function microappPages(kit: PageKit) {
  const { api, el, icon, button, toggle, row, group, heading } = kit;
  // The Check for update or Review again button whose call is waiting, and a count that tells a late answer apart.
  let checking: string | undefined;
  // What the last Check for update found, shown on the microapp's Updates row in place: nothing new, or an update that
  // needs no new approval, staged and waiting for its Update button. An update that does need approval opens the review.
  const upToDate = new Set<string>();
  const ready = new Map<string, Staged>();
  const updated = new Set<string>();
  let updating: string | undefined;
  // When each update in ready was staged, so its Update ignores a click that came too soon, as the review's does.
  const readyAt = new Map<string, number>();
  const discard = (token: string) => void api.discardImport(token).catch(() => undefined);
  const dropReady = (id: string) => {
    const staged = ready.get(id);
    ready.delete(id);
    if (staged !== undefined) discard(staged.token);
  };
  let asked = 0;
  // The one open update review: what was staged, the switches as this page has them, and where its answer goes.
  let review: { id: string; staged: Staged; on: Set<string>; at: string; shownAt: number } | undefined;
  // True while Update's call is waiting, so a second click does nothing.
  let approving = false;

  function summary(m: Microapp): string {
    if (m.changedOnDisk) return "Changed on disk. Review it before it runs again.";
    const total = m.permissions.length;
    if (total === 0) return "Asks for nothing.";
    const on = m.permissions.filter((p) => p.on).length;
    if (on === total) return total === 1 ? "Its one permission is on." : `All ${total} permissions on.`;
    if (on === 0) return total === 1 ? "Its one permission is off." : `All ${total} permissions off.`;
    return `${on} of ${total} permissions on.`;
  }

  function withProblem(r: HTMLElement, at: string): HTMLElement {
    const failed = kit.problemFor(at);
    if (failed) r.querySelector(".grow")!.append(failed);
    return r;
  }

  // The crumbs above a page: each part but the last is a button back.
  function crumbs(...parts: [string, string?, (() => void)?][]): HTMLElement {
    const nav = el("nav", "c-crumbs");
    nav.setAttribute("aria-label", "Breadcrumb");
    parts.forEach(([text, key, go], i) => {
      if (i > 0) {
        const sep = el("span", "sep");
        sep.append(icon("chevron-right"));
        nav.append(sep);
      }
      if (key === undefined || go === undefined) {
        nav.append(el("span", "cur", text));
        return;
      }
      const b = el("button", undefined, text);
      b.type = "button";
      b.dataset.key = key;
      b.addEventListener("click", go);
      nav.append(b);
    });
    return nav;
  }

  function nameWithUpdate(name: string, version: string): HTMLElement {
    const label = el("span", "s-namerow");
    label.append(name, " ", el("span", "s-badge is-update", `Update ${version}`));
    return label;
  }

  function renderMicroapps(): Node[] {
    const microapps = kit.microapps();
    // The person's GitHub login, for a private github.com repository (issue #320), after the ways to add one.
    const title = el("div", "s-titlerow");
    title.append(...heading("Microapps"), kit.docsLink());
    const out: Node[] = [title, kit.addWays(), group("GitHub", row(GITHUB_LOGIN, GITHUB_LOGIN_DETAIL,
      kit.generalToggle(GITHUB_LOGIN, "github-login", "githubLogin")))];
    if (microapps.length === 0) return [...out, el("p", "s-empty", "No microapps are installed.")];
    const updates = microapps.filter((m) => m.update !== undefined && UPDATABLE.has(m.source));
    const all = kit.updateAllState();
    if (updates.length > 0 || all.on !== undefined || all.done !== undefined) out.push(updateAllGroup(updates, all));
    const rows = microapps.map((m) => {
      const from = SOURCES[m.source];
      // One Community has a newer version of says so beside its name (ADR 0074).
      const name = m.update === undefined ? m.name : nameWithUpdate(m.name, m.update);
      const r = row(name, from === undefined ? summary(m) : `${summary(m)} ${from}.`, icon("chevron-right", "chev"));
      r.prepend(kit.appLogo(m.name, m.hasIcon ? `/_icons/${encodeURIComponent(m.id)}` : undefined));
      r.classList.add("is-link");
      r.tabIndex = 0;
      r.setAttribute("role", "link");
      r.dataset.key = `open:${m.id}`;
      kit.activates(r, () => kit.show({ kind: "microapp", id: m.id }));
      return r;
    });
    return [...out, group(`Installed · ${microapps.length}`, ...rows)];
  }

  // One row: how many apps Community has a newer version of, and Update all; while it runs, which one it is on; after,
  // what it did.
  function updateAllGroup(updates: Microapp[], all: UpdateAllState): Node {
    const at = "update-all";
    // The apps whose update asks for new permissions, as the last Update all found, that still have it: Update all can't
    // approve them (ADR 0023), so each gets a row of its own with Review, which opens that review.
    const needsReview = new Set(all.done?.reviewIds ?? []);
    const waiting = updates.filter((m) => needsReview.has(m.id));
    const rest = updates.filter((m) => !needsReview.has(m.id));
    const b = button("Update all", "primary", at, () => runUpdateAll(rest));
    b.disabled = all.on !== undefined || rest.length === 0 || checking !== undefined || updating !== undefined || review !== undefined;
    let label: string;
    let detail: string | undefined;
    if (all.on !== undefined) {
      b.replaceChildren(kit.spinner(), "Updating…");
      label = `Updating ${all.on.name}`;
      detail = `${all.on.n} of ${all.on.of}`;
    } else {
      const count = (n: number) => n === 1 ? "1 app has" : `${n} apps have`;
      label = updates.length === 0 ? "Everything from Community is up to date"
        : rest.length === 0 ? `${waiting.length === 1 ? "1 update needs" : `${waiting.length} updates need`} your review`
        : `${count(rest.length)} an update on Community`;
      detail = all.done === undefined ? "Apps that ask for new permissions wait for your review." : updateAllWords(all.done);
    }
    const rows: Node[] = [withProblem(row(label, detail, b), at)];
    for (const m of waiting) {
      const key = `review-update:${m.id}`;
      const go = button("Review", "", key, () => {
        kit.show({ kind: "microapp", id: m.id });
        check(m, `update:${m.id}`);
      });
      go.disabled = all.on !== undefined || checking !== undefined || review !== undefined;
      const r = row(nameWithUpdate(m.name, m.update ?? ""), "Asks for new permissions", go);
      r.prepend(kit.appLogo(m.name, m.hasIcon ? `/_icons/${encodeURIComponent(m.id)}` : undefined));
      rows.push(withProblem(r, key));
    }
    return group("Updates", ...rows);
  }


  // Update all runs in main (ADR 0078), so it goes on when the person leaves this page or closes settings; each step
  // reloads the list, and with it the state this row shows.
  function runUpdateAll(updates: Microapp[]): void {
    if (kit.updateAllState().on !== undefined || checking !== undefined || updating !== undefined || review !== undefined) return;
    for (const m of updates) dropReady(m.id);
    void kit.attempt("update-all", () => api.updateAll());
  }

  function permissionRow(m: Microapp, p: Permission): Node {
    const label = p.label;
    const at = `perm:${m.id}:${p.key}`;
    const folder = p.key.startsWith("folder:") ? m.folders.find((f) => `folder:${f.index}` === p.key) : undefined;
    const isOn = (k: string) => m.permissions.some((x) => x.key === k && x.on);
    const save = (on: boolean) => void kit.attempt(at, () => api.setPermission(m.id, p.key, on));
    const set = (on: boolean) => {
      if (on && m.mixed !== undefined && kit.completesMix(isOn, p.key)) void kit.confirmTurnOn(label, m.mixed).then((yes) => yes && save(true));
      else save(on);
    };
    let r: HTMLElement;
    if (folder) {
      // Why it wants one until a folder is chosen, then the folder.
      const detail = folder.path ?? p.text;
      const choose = button(folder.path === undefined ? "Choose…" : "Change…", "ghost", `choose:${m.id}:${folder.index}`,
        () => void kit.attempt(at, () => api.chooseFolderFor(m.id, folder.index)));
      // With no folder yet, turning the switch on is choosing one: the same dialog as Choose…, which switches it on
      // when a folder is picked and changes nothing when the person cancels. A switch that could not be pressed gave
      // no hint of what to do first.
      const flip = (on: boolean) => {
        if (on && folder.path === undefined) void kit.attempt(at, () => api.chooseFolderFor(m.id, folder.index));
        else set(on);
      };
      r = row(label, detail, choose, toggle(label, p.on, `switch:${m.id}:${p.key}`, flip));
    } else if (ONE_LINE(p.key)) {
      r = row(label, undefined, toggle(label, p.on, `switch:${m.id}:${p.key}`, set));
    } else {
      r = row(kit.permissionTitle(label, p.weight), p.text, toggle(label, p.on, `switch:${m.id}:${p.key}`, set));
    }
    return withProblem(r, at);
  }

  function capRow(m: Microapp): Node {
    const at = `cap:${m.id}`;
    const input = el("input", "c-input s-input is-number");
    input.type = "number";
    input.min = "1";
    input.max = "100";
    input.placeholder = "No limit";
    input.value = m.cap === null ? "" : String(m.cap);
    input.setAttribute("aria-label", "Hourly limit");
    input.dataset.key = at;
    input.addEventListener("change", () => {
      const text = input.value.trim();
      const cap = text === "" ? null : Number(text);
      void kit.attempt(at, () => api.setCap(m.id, cap));
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") input.blur();
    });
    return withProblem(row("Hourly limit", "The most tasks this app can start with your agent in one hour.", input), at);
  }

  // Check for update stages the microapp again from its source, and Review again stages Lobby's own copy of it. A refusal
  // is discarded at once and shown under the button; anything else opens the review. An answer that comes after the
  // person left is discarded.
  // A button's spinner stays at least this long, so a quick answer doesn't just blink it.
  const SPIN_MS = 500;
  const held = (since: number) => new Promise<void>((done) => setTimeout(done, Math.max(0, since + SPIN_MS - performance.now())));

  function check(m: Microapp, at: string): void {
    if (checking !== undefined || review !== undefined) return;
    checking = at;
    upToDate.delete(m.id);
    updated.delete(m.id);
    dropReady(m.id);
    const mine = ++asked, since = performance.now();
    kit.render();
    void kit.attempt(at, async () => {
      let staged: Staged;
      try {
        staged = await api.checkForUpdate(m.id);
      } finally {
        await held(since);
        if (mine === asked) checking = undefined;
      }
      if (mine !== asked || review !== undefined) {
        discard(staged.token);
        return;
      }
      if (staged.refusal !== undefined) {
        discard(staged.token);
        throw new Error(staged.refusal);
      }
      if (staged.upToDate) {
        discard(staged.token);
        upToDate.add(m.id);
        return;
      }
      if (staged.update !== undefined && !staged.update.needsApproval) {
        ready.set(m.id, staged);
        readyAt.set(m.id, performance.now());
        return;
      }
      review = { id: m.id, staged, on: new Set(staged.asks.filter((a) => a.startOn).map((a) => a.key)), at, shownAt: performance.now() };
    }).then(() => {
      // The button was disabled while it waited, which lost the focus: it goes back to it, to the Update that took its
      // place, or to the review it opened.
      if (mine !== asked) return;
      const next = review?.id === m.id ? `crumb:microapp:${m.id}` : ready.has(m.id) ? `apply:${m.id}` : at;
      document.querySelector<HTMLElement>(`[data-key="${CSS.escape(next)}"]`)?.focus();
    });
  }

  // The Update button on the Updates row: the staged update approved with the switches as they are now. It adds no
  // permission (else the review opens), so every key is sent and the importer keeps each one as it is now.
  function applyReady(m: Microapp, at: string, event: Event): void {
    const staged = ready.get(m.id);
    if (staged === undefined || updating !== undefined) return;
    if (event.timeStamp - (readyAt.get(m.id) ?? 0) < kit.settleMs) return;
    const keys = staged.asks.filter((a) => !a.key.startsWith("folder:")).map((a) => a.key);
    updating = m.id;
    const since = performance.now();
    kit.render();
    void kit.attempt(at, async () => {
      try {
        const answer = await api.approveImport(staged.token, keys);
        await held(since);
        // (only its own: the person may have left and checked again while it waited)
        const mine = ready.get(m.id) === staged;
        if (mine) ready.delete(m.id);
        if (!answer.ok) throw new Error(answer.reason);
        if (mine) updated.add(m.id);
        await kit.reload();
      } finally {
        updating = undefined;
      }
    }).then(() => document.querySelector<HTMLElement>(`[data-key="${CSS.escape(`update:${m.id}`)}"]`)?.focus());
  }

  // Closes the open review, if any, and deletes its staged copy.
  function closeReview(): void {
    if (review === undefined) return;
    const { token } = review.staged;
    review = undefined;
    discard(token);
  }

  function approve(m: Microapp): void {
    if (review === undefined || approving) return;
    const { staged, on, at } = review;
    const keys = staged.asks.filter((a) => !a.key.startsWith("folder:") && on.has(a.key)).map((a) => a.key);
    approving = true;
    kit.render();
    void kit.attempt(at, async () => {
      try {
        const answer = await api.approveImport(staged.token, keys);
        review = undefined;
        if (!answer.ok) throw new Error(answer.reason);
        await kit.reload();
      } finally {
        approving = false;
      }
    }).then(() => {
      if (kit.microapps().some((x) => x.id === m.id)) document.querySelector<HTMLElement>(`[data-key="${CSS.escape(at)}"]`)?.focus();
    });
  }

  // One ask in the review, built as the page builds a permission row, with its weight's tag and "New" on an added key.
  function askRow(m: Microapp, r: NonNullable<typeof review>, a: Staged["asks"][number]): Node {
    const added = r.staged.update?.added.includes(a.key) === true;
    const tag = TAGS[a.weight] === undefined ? [] : [el("span", `c-tag is-${a.weight}`, TAGS[a.weight])];
    const key = `ask:${m.id}:${a.key}`;
    const mixed = r.staged.findings.find((f) => f.code === "sessions-with-acting")?.message;
    const flip = (next: boolean) => {
      if (next) r.on.add(a.key);
      else r.on.delete(a.key);
      kit.render();
    };
    const set = (next: boolean) => {
      if (next && mixed !== undefined && kit.completesMix((k) => r.on.has(k), a.key)) void kit.confirmTurnOn(a.label, mixed).then((yes) => yes && flip(true));
      else flip(next);
    };
    const title = (t: string | HTMLElement) => {
      const l = document.createDocumentFragment();
      l.append(t);
      if (added) l.append(el("span", "c-tag accent", "New"));
      return l;
    };
    if (a.key.startsWith("folder:")) {
      // A folder is granted only by choosing it on the page, so the review shows the one kept, and no choice.
      const path = m.folders.find((f) => `folder:${f.index}` === a.key)?.path;
      const on = m.permissions.some((p) => p.key === a.key && p.on);
      return row(title(a.label), path ?? a.text, ...tag, toggle(a.label, path !== undefined && on, key, set, true));
    }
    if (ONE_LINE(a.key)) return row(title(a.label), undefined, ...tag, toggle(a.label, r.on.has(a.key), key, set));
    return row(title(kit.permissionTitle(a.label, a.weight)), a.text, ...tag, toggle(a.label, r.on.has(a.key), key, set));
  }

  function renderReview(m: Microapp, r: NonNullable<typeof review>): Node[] {
    const { staged } = r;
    const update = staged.update;
    const out: Node[] = [
      crumbs(["Microapps", "crumb:microapps", () => kit.show({ kind: "microapps" })],
        [m.name, `crumb:microapp:${m.id}`, () => {
          closeReview();
          kit.render();
        }],
        ["Update"]),
      ...heading(staged.name, update === undefined ? staged.version : `${staged.version} · Update from ${update.fromVersion}`),
    ];
    // Review again stages Lobby's own copy, never the source it was first added from.
    // A folder's path is left out, as in the add dialog: the person chose it. A git address says where the code is from.
    const about: Node[] = [];
    if (m.changedOnDisk) about.push(row("From", "Lobby's copy, as it is on disk now"));
    else if (staged.source.kind === "git") about.push(row("From", el("span", "s-mono", from(staged.source))));
    if (about.length > 0) out.push(group(undefined, ...about));
    const controls = update?.sessionControls;
    if (update !== undefined && (update.added.length > 0 || update.toolsChanged.length > 0 || controls !== undefined)) {
      out.push(group(`Changed since ${update.fromVersion}`,
        ...update.added.map((key) => row(staged.asks.find((a) => a.key === key)?.label ?? key, "A new permission. It starts as a new one would.")),
        ...(controls === "added" ? [row(OWN_CONTROLS, `New. ${OWN_CONTROLS_DETAIL}`)] : []),
        ...(controls === "removed" ? [row(OWN_CONTROLS, "Taken away. Lobby's bar shows its session button again.")] : []),
        ...update.toolsChanged.map((name) => row(el("span", "s-mono", name), "This tool's definition changed."))));
    }
    out.push(el("p", "s-asks-head", staged.heading));
    const own = staged.ownSessionControls ? [row(OWN_CONTROLS, OWN_CONTROLS_DETAIL)] : [];
    out.push(staged.asks.length === 0
      ? group(undefined, kit.emptyRow("Needs no permissions"), ...own)
      : group(undefined, ...staged.asks.map((a) => askRow(m, r, a)), ...own));
    if (staged.findings.length > 0) {
      const found = el("div", "s-callouts");
      found.append(el("div", "c-sh normal", "What Lobby's check found"), ...staged.findings.map((f) => {
        const c = el("div", "c-callout warning");
        c.append(icon("triangle-alert"), el("span", undefined, f.message));
        return c;
      }));
      out.push(found);
    }
    const foot = el("div", "s-foot");
    const shownAt = r.shownAt;
    const go = button("Update", "primary", `confirm-update:${m.id}`, (event) => {
      if (event.timeStamp - shownAt < kit.settleMs) return;
      approve(m);
    });
    go.disabled = approving;
    foot.append(el("div", "d", "Nothing changes before you press Update."),
      button("Cancel", "ghost", `cancel-update:${m.id}`, () => {
        closeReview();
        kit.render();
      }),
      go);
    out.push(foot);
    return out;
  }

  // What a microapp uses while it runs, after its lead: read when its page shows and every 5 seconds while that page
  // is in sight, never otherwise (ADR 0039). The numbers are only shown: nothing compares them or acts on them.
  const USAGE_EVERY_MS = 5_000;
  let usageTimer: number | undefined;
  function watchUsage(id: string, lead: Element, words: string): void {
    window.clearInterval(usageTimer);
    const read = () => {
      if (!lead.isConnected) {
        window.clearInterval(usageTimer);
        usageTimer = undefined;
        return;
      }
      if (document.visibilityState !== "visible") return;
      api.usage().then((all) => {
        const u = all.find((x) => x.id === id);
        lead.textContent = u === undefined ? words : `${words} · ${usageText(u)}`;
      }, () => undefined);
    };
    read();
    usageTimer = window.setInterval(read, USAGE_EVERY_MS);
  }

  function renderMicroapp(m: Microapp): Node[] {
    if (review?.id === m.id) return renderReview(m, review);
    const source = SOURCES[m.source];
    // A microapp changed on disk has no version: its lead is where it came from alone.
    const lead = [m.version, source].filter((x) => x !== undefined && x !== "").join(" · ");
    const head = heading(m.name, lead);
    if (!m.changedOnDisk && head[1] instanceof Element) watchUsage(m.id, head[1], lead);
    const out: Node[] = [crumbs(["Microapps", "crumb:microapps", () => kit.show({ kind: "microapps" })], [m.name]), ...head];
    if (m.opens === true) {
      // Settings closes, and the app's page opens.
      const title = el("div", "s-titlerow");
      title.append(head[0]!, button("Open", "", `open-app:${m.id}`, () => api.openTab(m.id)));
      out.splice(1, 1, title);
    }
    if (m.changedOnDisk) {
      const at = `review-again:${m.id}`;
      const callout = el("div", "c-callout warning");
      callout.append(icon("triangle-alert"), el("span", undefined, "This microapp changed on disk. Lobby won't run it until you review it again."));
      const acts = el("div", "s-callout-acts");
      const again = button("Review again…", "", at, () => check(m, at));
      again.disabled = checking === at;
      if (again.disabled) again.replaceChildren(kit.spinner(), "Checking…");
      acts.append(again);
      const failed = kit.problemFor(at);
      if (failed) acts.append(failed);
      out.push(callout, acts);
      return out;
    }
    out.push(m.permissions.length === 0
      ? group("Permissions", kit.emptyRow("Needs no permissions"))
      : group("Permissions", ...m.permissions.map((p) => permissionRow(m, p))));
    if (m.permissions.some((p) => AGENT_KEYS.has(p.key))) out.push(group("Agent tasks", capRow(m)));
    if (m.alwaysRun.length > 0) {
      out.push(group("Programs it runs without asking", ...m.alwaysRun.map((c) => {
        const at = `forget:${m.id}:${c.argv.join("\u0000")}`;
        // Always the app's own work folder (workDir in main), so the folder isn't shown.
        return withProblem(row(el("pre", "c-code s-command", kit.commandLine(c.argv)), undefined,
          button("Stop allowing", "ghost", at, () => void kit.attempt(at, () => api.forgetAlwaysRun(m.id, c.argv)))), at);
      })));
    }
    if (UPDATABLE.has(m.source)) {
      const at = `update:${m.id}`;
      const found = ready.get(m.id);
      let b: HTMLButtonElement;
      let note: string | undefined;
      if (found !== undefined) {
        const apply = `apply:${m.id}`;
        b = button("Update", "primary", apply, (event) => applyReady(m, apply, event));
        b.disabled = updating === m.id;
        if (b.disabled) b.replaceChildren(kit.spinner(), "Updating…");
        note = found.version !== m.version ? `Version ${found.version} is available` : "A different copy is available";
        out.push(group("Updates", withProblem(withProblem(row(`Version ${m.version}`, note, b), apply), at)));
      } else {
        b = button("Check for update", "", at, () => check(m, at));
        b.disabled = checking === at;
        if (b.disabled) b.replaceChildren(kit.spinner(), "Checking…");
        note = upToDate.has(m.id) ? "Up to date" : updated.has(m.id) ? "Updated"
          : m.update !== undefined ? `Version ${m.update} is on Community. Check for update to review it.` : undefined;
        // (an Update that failed is gone, so its reason shows here)
        out.push(group("Updates", withProblem(withProblem(row(`Version ${m.version}`, note, b), `apply:${m.id}`), at)));
      }
    }
    {
      const at = `remove:${m.id}`;
      const wrap = el("div", "s-remove");
      const remove = button("Remove app", "danger solid", at, () => {
        void kit.confirmAsk(`Remove ${m.name}?`, REMOVE_WORDS[m.source], "Remove", "danger solid").then((yes) => {
          if (yes) void kit.attempt(at, async () => {
            const answer = await api.removeMicroapp(m.id);
            if (!answer.ok) throw new Error(answer.reason);
            kit.show({ kind: "microapps" });
            await kit.reload();
          });
        });
      });
      wrap.append(remove);
      if (!m.removable) {
        remove.disabled = true;
        wrap.append(el("p", "s-remove-note", "This app comes with Lobby and cannot be removed."));
      }
      const failed = kit.problemFor(at);
      if (failed) wrap.append(failed);
      out.push(wrap);
    }
    return out;
  }

  return {
    renderMicroapps,
    renderMicroapp,
    crumbs,
    // Leaving the page, for another section or because the microapp is gone: an open review is discarded and a check
    // still waiting is answered into nothing.
    leave(): void {
      closeReview();
      for (const id of [...ready.keys()]) dropReady(id);
      upToDate.clear();
      updated.clear();
      if (checking !== undefined) asked++;
      checking = undefined;
    },
    // Escape: closes the review, back to the microapp's page. False when none was open.
    escape(): boolean {
      if (review === undefined) return false;
      closeReview();
      return true;
    },
  };
}
