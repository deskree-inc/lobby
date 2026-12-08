// The Microapps section of settings: the installed list, each microapp's own page, and the review of an update. Every
// word that came from a microapp (its name, description, version, a path, a tool's name, a finding, a refusal) is put on
// the page as text, never as markup. Nothing here decides anything: each change is a call the main process checks. It
// gets the page's building blocks from settings.ts, which it never imports: that file starts the page when loaded.
import type { Staged } from "../../main/microapps/importer";
import type { IconName } from "../../shared/icons";

type Weight = "normal" | "strong" | "strongest";
interface Permission { key: string; text: string; weight: Weight; on: boolean }
interface Folder { index: number; purpose: string; write: boolean; path?: string; on: boolean }
interface Remembered { argv: string[]; cwd: string; since: number }
export interface Microapp {
  id: string; name: string; version: string; source: "shipped" | "folder" | "git" | "draft" | "session"; changedOnDisk: boolean;
  permissions: Permission[]; cap: number | null; startsInWindow: number; folders: Folder[]; alwaysRun: Remembered[];
  removable: boolean;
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
  approveImport(token: string, on: string[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  discardImport(token: string): Promise<void>;
}
// What the page needs from settings.ts.
export interface PageKit {
  api: MicroappApi;
  microapps(): Microapp[];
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
  activates(node: HTMLElement, go: () => void): void;
  logo(text: string): HTMLElement;
  initials(name: string): string;
}

const SOURCES: Record<Microapp["source"], string> = {
  shipped: "Comes with Lobby", folder: "Added from a folder", git: "Added from git", draft: "Made with your agent",
  session: "Added from a shared session",
};
// Only these sources can be staged again from where they came from; the importer refuses the others.
const UPDATABLE = new Set<Microapp["source"]>(["folder", "git"]);
const AGENT_KEYS = new Set(["agent-read", "agent-act"]);
// Permissions whose words are short enough to be the row's only line.
const ONE_LINE = (key: string) => key === "camera" || key === "microphone" || key.startsWith("domain:") || key.startsWith("uses:");
const TAGS: Partial<Record<Weight, string>> = { strong: "Strong", strongest: "Strongest" };

export function microappPages(kit: PageKit) {
  const { api, el, icon, button, toggle, row, group, heading } = kit;
  // Which microapp's Remove is asking.
  let removing: string | undefined;
  // The Check for update or Review again button whose call is waiting, and a count that tells a late answer apart.
  let checking: string | undefined;
  let asked = 0;
  // The one open update review: what was staged, the switches as this page has them, and where its answer goes.
  let review: { id: string; staged: Staged; on: Record<string, boolean>; at: string; shownAt: number } | undefined;
  // True while Update's call is waiting, so a second click does nothing.
  let approving = false;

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

  function withProblem(r: HTMLElement, at: string): HTMLElement {
    const failed = kit.problemFor(at);
    if (failed) r.querySelector(".grow")!.append(failed);
    return r;
  }

  function crumbs(...parts: [string, string?, (() => void)?][]): HTMLElement {
    const nav = el("nav", "c-crumbs");
    nav.setAttribute("aria-label", "Breadcrumb");
    parts.forEach(([text, key, go], i) => {
      if (i > 0) nav.append(el("span", "sep", "/"));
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

  function renderMicroapps(): Node[] {
    // Only the microapps installed (the product owner, 2026-12-04): adding one starts from Home's + menu.
    const microapps = kit.microapps();
    const out: Node[] = [...heading("Microapps")];
    if (microapps.length === 0) return [...out, el("p", "s-empty", "No microapps are installed.")];
    const rows = microapps.map((m) => {
      const r = row(m.name, `${summary(m)} ${SOURCES[m.source]}.`, icon("chevron-right", "chev"));
      r.prepend(kit.logo(kit.initials(m.name)));
      r.classList.add("is-link");
      r.tabIndex = 0;
      r.setAttribute("role", "link");
      r.dataset.key = `open:${m.id}`;
      kit.activates(r, () => kit.show({ kind: "microapp", id: m.id }));
      return r;
    });
    return [...out, group(`Installed · ${microapps.length}`, ...rows)];
  }

  function permissionRow(m: Microapp, p: Permission): Node {
    const label = permissionLabel(p.key, m);
    const at = `perm:${m.id}:${p.key}`;
    const folder = p.key.startsWith("folder:") ? m.folders.find((f) => `folder:${f.index}` === p.key) : undefined;
    const set = (on: boolean) => void kit.attempt(at, () => api.setPermission(m.id, p.key, on));
    let r: HTMLElement;
    if (folder) {
      const detail = folder.path === undefined ? "No folder chosen yet." : folder.path;
      const choose = button(folder.path === undefined ? "Choose…" : "Change…", "ghost", `choose:${m.id}:${folder.index}`,
        () => void kit.attempt(at, () => api.chooseFolderFor(m.id, folder.index)));
      r = row(label, detail, choose, toggle(label, p.on, `switch:${m.id}:${p.key}`, set, folder.path === undefined));
    } else if (ONE_LINE(p.key)) {
      // Its words already say it all: "Use the camera.", "Connect to api.example.com."
      const text = p.text.replace(/\.$/, "");
      r = row(text, undefined, toggle(text, p.on, `switch:${m.id}:${p.key}`, set));
    } else {
      r = row(label, p.text, toggle(label, p.on, `switch:${m.id}:${p.key}`, set));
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
    input.setAttribute("aria-label", "Tasks an hour");
    input.dataset.key = at;
    input.addEventListener("change", () => {
      const text = input.value.trim();
      const cap = text === "" ? null : Number(text);
      void kit.attempt(at, () => api.setCap(m.id, cap));
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") input.blur();
    });
    const started = m.startsInWindow === 1 ? "1 started in the last hour." : `${m.startsInWindow} started in the last hour.`;
    return withProblem(row("Tasks an hour", `Leave empty for no limit. ${started}`, input), at);
  }

  // Check for update and Review again: stages the microapp again from its source. A refusal is discarded at once and
  // shown under the button; anything else opens the review. An answer that comes after the person left is discarded.
  function check(m: Microapp, at: string): void {
    if (checking !== undefined || review !== undefined) return;
    checking = at;
    const mine = ++asked;
    kit.render();
    void kit.attempt(at, async () => {
      let staged: Staged;
      try {
        staged = await api.checkForUpdate(m.id);
      } finally {
        if (mine === asked) checking = undefined;
      }
      if (mine !== asked || review !== undefined) {
        void api.discardImport(staged.token).catch(() => undefined);
        return;
      }
      if (staged.refusal !== undefined) {
        void api.discardImport(staged.token).catch(() => undefined);
        throw new Error(staged.refusal);
      }
      review = { id: m.id, staged, on: Object.fromEntries(staged.asks.map((a) => [a.key, a.startOn])), at, shownAt: performance.now() };
    }).then(() => {
      // The button was disabled while it waited, which lost the focus: it goes back to it, or to the review it opened.
      if (mine !== asked) return;
      const next = review?.id === m.id ? `crumb:microapp:${m.id}` : at;
      document.querySelector<HTMLElement>(`[data-key="${CSS.escape(next)}"]`)?.focus();
    });
  }

  // Closes the open review, if any, and deletes its staged copy.
  function closeReview(): void {
    if (review === undefined) return;
    const { token } = review.staged;
    review = undefined;
    void api.discardImport(token).catch(() => undefined);
  }

  function approve(m: Microapp): void {
    if (review === undefined || approving) return;
    const { staged, on, at } = review;
    const keys = staged.asks.filter((a) => !a.key.startsWith("folder:") && on[a.key]).map((a) => a.key);
    approving = true;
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

  function askRow(m: Microapp, r: NonNullable<typeof review>, a: Staged["asks"][number]): Node {
    const added = r.staged.update?.added.includes(a.key) === true;
    const tag = TAGS[a.weight] === undefined ? [] : [el("span", `c-tag is-${a.weight}`, TAGS[a.weight])];
    const key = `ask:${m.id}:${a.key}`;
    const set = (on: boolean) => {
      r.on[a.key] = on;
      kit.render();
    };
    const labelled = (label: string) => {
      const l = document.createDocumentFragment();
      l.append(label);
      if (added) l.append(" ", el("span", "c-tag is-new", "New"));
      return l;
    };
    if (a.key.startsWith("folder:")) {
      // A folder is granted only by choosing it on the page, so the review shows the one kept, and no choice.
      const label = permissionLabel(a.key, m);
      const path = m.folders.find((f) => `folder:${f.index}` === a.key)?.path;
      return row(labelled(label), path ?? "No folder chosen yet.", ...tag, toggle(label, path !== undefined && a.startOn, key, set, true));
    }
    if (ONE_LINE(a.key)) {
      const text = a.text.replace(/\.$/, "");
      return row(labelled(text), undefined, ...tag, toggle(text, r.on[a.key] === true, key, set));
    }
    const label = permissionLabel(a.key, m);
    return row(labelled(label), a.text, ...tag, toggle(label, r.on[a.key] === true, key, set));
  }

  // Where the staged copy came from: a folder's path, or a git address at its commit.
  function from(source: Staged["source"]): string {
    if (source.kind === "folder") return source.path;
    if (source.kind === "git") return `${source.url} at ${source.commit}${source.subfolder === undefined ? "" : ` · ${source.subfolder}`}`;
    return SOURCES[source.kind];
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
    const about = [row("From", el("span", "s-mono", from(staged.source)))];
    if (staged.description !== "") about.push(row("Description", staged.description));
    out.push(group(undefined, ...about));
    if (update !== undefined && (update.added.length > 0 || update.toolsChanged.length > 0)) {
      out.push(group(`Changed since ${update.fromVersion}`,
        ...update.added.map((key) => {
          const words = staged.asks.find((a) => a.key === key);
          const label = words !== undefined && ONE_LINE(key) ? words.text.replace(/\.$/, "") : permissionLabel(key, m);
          return row(label, "A new permission. It starts as a new one would.");
        }),
        ...update.toolsChanged.map((name) => row(el("span", "s-mono", name), "This tool's definition changed."))));
    }
    out.push(el("p", "s-asks-head", staged.heading));
    out.push(staged.asks.length === 0
      ? group(undefined, row("Needs no permissions"))
      : group(undefined, ...staged.asks.map((a) => askRow(m, r, a))));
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

  function renderMicroapp(m: Microapp): Node[] {
    if (review?.id === m.id) return renderReview(m, review);
    const lead = m.version === "" ? SOURCES[m.source] : `${m.version} · ${SOURCES[m.source]}`;
    const out: Node[] = [crumbs(["Microapps", "crumb:microapps", () => kit.show({ kind: "microapps" })], [m.name]), ...heading(m.name, lead)];
    if (m.changedOnDisk) {
      const at = `review-again:${m.id}`;
      const callout = el("div", "c-callout warning");
      callout.append(icon("triangle-alert"), el("span", undefined, "This microapp changed on disk. Lobby won't run it until you review it again."));
      const acts = el("div", "s-callout-acts");
      const again = button(checking === at ? "Checking…" : "Review again…", "", at, () => check(m, at));
      again.disabled = checking === at;
      acts.append(again);
      const failed = kit.problemFor(at);
      if (failed) acts.append(failed);
      out.push(callout, acts);
      return out;
    }
    out.push(m.permissions.length === 0
      ? group("Permissions", row("Needs no permissions"))
      : group("Permissions", ...m.permissions.map((p) => permissionRow(m, p))));
    if (m.permissions.some((p) => AGENT_KEYS.has(p.key))) out.push(group("Agent tasks", capRow(m)));
    if (m.alwaysRun.length > 0) {
      out.push(group("Programs it runs without asking", ...m.alwaysRun.map((c) => {
        const at = `forget:${m.id}:${c.argv.join("\u0000")}`;
        return withProblem(row(el("span", "s-mono", c.argv.join(" ")), `In ${c.cwd}`,
          button("Forget", "ghost", at, () => void kit.attempt(at, () => api.forgetAlwaysRun(m.id, c.argv)))), at);
      })));
    }
    if (UPDATABLE.has(m.source)) {
      const at = `update:${m.id}`;
      const b = button(checking === at ? "Checking…" : "Check for update", "", at, () => check(m, at));
      b.disabled = checking === at;
      out.push(group("Updates", withProblem(row(`Version ${m.version}`, undefined, b), at)));
    }
    if (m.removable) {
      const at = `remove:${m.id}`;
      const r = removing === m.id
        ? row(`Remove ${m.name}?`, "It comes off Home and out of Lobby.",
          button("Cancel", "ghost", `cancel-remove:${m.id}`, () => {
            removing = undefined;
            kit.render();
          }),
          button("Remove", "danger", `confirm-remove:${m.id}`, () => void kit.attempt(at, async () => {
            const answer = await api.removeMicroapp(m.id);
            if (!answer.ok) throw new Error(answer.reason);
            removing = undefined;
            kit.show({ kind: "microapps" });
            await kit.reload();
          })))
        : row(`Remove ${m.name}`, undefined,
          button("Remove…", "danger", at, () => {
            removing = m.id;
            kit.render();
          }));
      const g = group(undefined, withProblem(r, at));
      g.classList.add("s-danger");
      out.push(g);
    }
    return out;
  }

  return {
    renderMicroapps,
    renderMicroapp,
    // Leaving the page, for another section or because the microapp is gone: an open review is discarded, a Remove
    // that asks is put away, and a check still waiting is answered into nothing.
    leave(): void {
      closeReview();
      removing = undefined;
      if (checking !== undefined) asked++;
      checking = undefined;
    },
    // Escape: closes the review, back to the microapp's page, or puts Remove's question away. False when neither was open.
    escape(): boolean {
      if (review === undefined && removing === undefined) return false;
      closeReview();
      removing = undefined;
      return true;
    },
  };
}
