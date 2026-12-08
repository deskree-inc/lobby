// Adding a microapp, in settings (stage 3 Task 64): the Add a microapp page (choose a folder, drop one, or fetch a git
// address), then the review of what the importer staged. Nothing is installed or granted before Add (decision 5); a
// review stays open in the main process until Lobby quits unless Cancel discards it (decision 21); a folder is chosen or
// dropped here, never on the board (decision 32). Every word from the staged microapp is put on the page as text.
// settings.ts draws with the building blocks it passes in; importing this file does nothing.
import type { Staged } from "../../main/microapps/importer";
import type { IconName } from "../../shared/icons";

export type { Staged };
type Ask = Staged["asks"][number];
type AddSection = { kind: "add" } | { kind: "review" } | { kind: "microapps" };

// The permissions' names, as the rows beside their words show them, on the review and on a microapp's own page.
const NAMES: Record<string, string> = {
  sessions: "Your agent sessions",
  "agent-read": "Agent tasks that read",
  "agent-act": "Agent tasks that change files",
  commands: "Run programs",
  "outside-tools": "Tools for outside sessions",
  "shared-sessions": "Shared sessions",
};

export function permissionName(key: string): string {
  return NAMES[key] ?? key;
}

// Permissions whose words are short enough to be the row's only line.
export const ONE_LINE = (key: string) => key === "camera" || key === "microphone" || key.startsWith("domain:") || key.startsWith("uses:");

export interface ImportApi {
  chooseFolderToImport(): Promise<Staged | null>;
  importDroppedFolder(file: File): Promise<Staged>;
  importGit(url: string, subfolder?: string): Promise<Staged>;
  approveImport(token: string, on: string[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  discardImport(token: string): Promise<void>;
}

export interface AddKit {
  api: ImportApi;
  el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K];
  icon(name: IconName, cls?: string): SVGSVGElement;
  button(text: string, cls: string, key: string, onClick: (event: MouseEvent) => void): HTMLButtonElement;
  toggle(label: string, on: boolean, key: string, onChange: (on: boolean) => void, disabled?: boolean): HTMLButtonElement;
  row(label: string | Node, detail?: string | Node, ...acts: Node[]): HTMLDivElement;
  group(title: string | undefined, ...rows: Node[]): HTMLElement;
  heading(title: string, lead?: string): Node[];
  problemFor(at: string): Node | undefined;
  attempt(at: string, fn: () => Promise<unknown>): Promise<void>;
  render(): void;
  show(next: AddSection): void;
  // Added: the page reads the microapps again and shows this one's own page.
  added(id: string): Promise<void>;
}

const FOLDER_WORDS = " You choose it on this microapp's page once it is added.";
const WEIGHTS: Record<string, string> = { strong: "Strong", strongest: "Strongest" };
const SVG = "http://www.w3.org/2000/svg";

export function createAddMicroapp(kit: AddKit) {
  const { api, el, icon, button, toggle, row, group, heading } = kit;

  // What the person typed, kept across redraws.
  let url = "";
  let subfolder = "";
  let fetching = false;
  // The last git attempt was refused by the address check, so its field is marked.
  let refusedAddress = false;
  // Files are being dragged over the Add page.
  let over = false;
  // The open review and where its switches stand. Nothing is sent until Add.
  let reviewing: { staged: Staged; on: Record<string, boolean> } | undefined;
  let approving = false;

  // A staged import: its review, or, when the importer could not even read a name, its reason under the row it came from.
  async function open(staged: Staged): Promise<void> {
    if (staged.refusal !== undefined && staged.name === "") {
      await api.discardImport(staged.token).catch(() => undefined);
      throw new Error(staged.refusal);
    }
    reviewing = { staged, on: Object.fromEntries(staged.asks.map((a) => [a.key, a.startOn])) };
    kit.show({ kind: "review" });
  }

  function chooseFolder(): void {
    void kit.attempt("add:folder", async () => {
      const staged = await api.chooseFolderToImport();
      if (staged !== null) await open(staged);
    });
  }

  function fetchGit(): void {
    if (fetching) return;
    const back = (document.activeElement as HTMLElement | null)?.dataset?.key;
    void kit.attempt("add:git", async () => {
      refusedAddress = false;
      fetching = true;
      kit.render();
      try {
        const sub = subfolder.trim();
        const staged = await api.importGit(url.trim(), sub === "" ? undefined : sub);
        refusedAddress = staged.refusal !== undefined && staged.name === "";
        await open(staged);
      } finally {
        fetching = false;
      }
    }).then(() => {
      // Disabled while it fetched, the control lost the focus; it gets it back when the page is still here.
      if (back !== undefined) document.querySelector<HTMLElement>(`[data-key="${CSS.escape(back)}"]`)?.focus();
    });
  }

  // ---- dragging a folder onto the page ----

  function drawDrop(drop: HTMLElement): void {
    drop.className = `s-drop${over ? " is-over" : ""}`;
    drop.replaceChildren(icon("folder"), over ? "Drop it to see what it asks for" : "Or drop a folder anywhere on this page");
  }

  // Changed in place, so nothing under the pointer is replaced while it drags.
  function setOver(next: boolean): void {
    if (over === next) return;
    over = next;
    const drop = document.querySelector<HTMLElement>(".s-drop");
    if (drop) drawDrop(drop);
  }

  const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") === true;

  function dragOver(event: DragEvent): void {
    if (!carriesFiles(event)) return;
    event.dataTransfer!.dropEffect = "copy";
    setOver(true);
  }

  // Leaving the window has no element to go to; moving between the page's own elements is followed by a dragover.
  function dragLeave(event: DragEvent): void {
    if (event.relatedTarget === null) setOver(false);
  }

  function drop(event: DragEvent): void {
    setOver(false);
    const file = event.dataTransfer?.files[0];
    if (file === undefined) return;
    void kit.attempt("add:folder", async () => open(await api.importDroppedFolder(file)));
  }

  // ---- drawing ----

  // The way back, then where the person is, as words.
  function crumbs(here: string, ...parts: [string, AddSection][]): HTMLElement {
    const nav = el("nav", "c-crumbs");
    nav.setAttribute("aria-label", "Breadcrumb");
    for (const [name, to] of parts) {
      const b = el("button", undefined, name);
      b.type = "button";
      b.dataset.key = `crumb:${to.kind}`;
      b.addEventListener("click", () => kit.show(to));
      nav.append(b, el("span", "sep", "/"));
    }
    nav.append(el("span", "cur", here));
    return nav;
  }

  // A field of the git row. Enter fetches.
  function field(label: string, placeholder: string, cls: string, key: string, value: string, set: (v: string) => void): HTMLInputElement {
    const input = el("input", `c-input s-mono ${cls}`);
    input.type = "text";
    input.spellcheck = false;
    input.placeholder = placeholder;
    input.value = value;
    input.disabled = fetching;
    input.setAttribute("aria-label", label);
    input.dataset.key = key;
    input.addEventListener("input", () => set(input.value));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") fetchGit();
    });
    return input;
  }

  function spinner(): SVGSVGElement {
    const svg = document.createElementNS(SVG, "svg");
    for (const [name, value] of [["class", "c-spin"], ["viewBox", "0 0 24 24"], ["fill", "none"], ["stroke", "currentColor"],
      ["stroke-width", "2"], ["stroke-linecap", "round"], ["aria-hidden", "true"]]) svg.setAttribute(name!, value!);
    const arc = document.createElementNS(SVG, "path");
    arc.setAttribute("d", "M21 12a9 9 0 1 1-6.22-8.56");
    svg.append(arc);
    return svg;
  }

  function renderAdd(): Node[] {
    const chooseRow = row("Choose a folder", "A folder on this Mac that holds a lobby.json.",
      button("Choose folder…", "", "add:choose", chooseFolder));
    const folderProblem = kit.problemFor("add:folder");
    if (folderProblem) chooseRow.querySelector(".grow")!.append(folderProblem);
    const dropArea = el("div");
    drawDrop(dropArea);

    const gitProblem = kit.problemFor("add:git");
    const address = field("Git address", "https://git.example.com/team/microapp", `is-url${refusedAddress && gitProblem ? " is-error" : ""}`,
      "add:url", url, (v) => (url = v));
    const sub = field("Subfolder", "Subfolder (optional)", "is-sub", "add:subfolder", subfolder, (v) => (subfolder = v));
    const fetch = button(fetching ? "Fetching…" : "Fetch", "", "add:fetch", fetchGit);
    if (fetching) {
      fetch.prepend(spinner());
      fetch.disabled = true;
    }
    const fields = el("div", "s-fields");
    fields.append(address, sub, fetch);
    const gitRow = row("Git address", "A public https address. Lobby copies the files and runs nothing in them.");
    gitRow.classList.add("top");
    gitRow.querySelector(".grow")!.append(fields, ...(gitProblem ? [gitProblem] : []));

    return [
      crumbs("Add a microapp", ["Microapps", { kind: "microapps" }]),
      ...heading("Add a microapp", "From a folder on this Mac or a public git address. You see what it asks for before anything is added."),
      group("From a folder", chooseRow, dropArea),
      group("From a git address", gitRow),
    ];
  }

  function askRow(ask: Ask, on: boolean): Node {
    const key = `review:switch:${ask.key}`;
    const weight = WEIGHTS[ask.weight];
    const tag = weight === undefined ? [] : [el("span", `c-tag is-${ask.weight}`, weight)];
    // A folder is granted only by choosing it on the microapp's page, so its switch here is off and can't be used.
    if (ask.key.startsWith("folder:")) {
      return row("A folder", `${ask.text}${FOLDER_WORDS}`, ...tag, toggle(ask.text.replace(/\.$/, ""), false, key, () => undefined, true));
    }
    const set = (next: boolean) => {
      reviewing!.on[ask.key] = next;
      kit.render();
    };
    if (ONE_LINE(ask.key)) {
      const text = ask.text.replace(/\.$/, "");
      return row(text, undefined, ...tag, toggle(text, on, key, set));
    }
    const label = permissionName(ask.key);
    return row(label, ask.text, ...tag, toggle(label, on, key, set));
  }

  function callouts(kind: "warning" | "danger", title: string | undefined, messages: string[]): HTMLElement {
    const box = el("div", "s-callouts");
    if (title !== undefined) box.append(el("div", "c-sh normal", title));
    for (const message of messages) {
      const c = el("div", `c-callout ${kind}`);
      c.append(icon("triangle-alert"), el("span", undefined, message));
      box.append(c);
    }
    return box;
  }

  function foot(words: Node, ...acts: Node[]): HTMLElement {
    const f = el("div", "s-foot");
    f.append(words, ...acts);
    return f;
  }

  function fromWords(source: Staged["source"]): string {
    if (source.kind === "git") {
      const at = `${source.url} at ${source.commit.slice(0, 7)}`;
      return source.subfolder === undefined ? at : `${at}, in ${source.subfolder}`;
    }
    return source.kind === "folder" ? source.path : "";
  }

  function renderReview(): Node[] {
    const { staged, on } = reviewing!;
    const cancel = button("Cancel", "ghost", "review:cancel", () => void kit.attempt("review", async () => {
      await api.discardImport(staged.token);
      reviewing = undefined;
      kit.show({ kind: "add" });
    }));
    const about = [row("From", el("span", "s-mono", fromWords(staged.source)))];
    if (staged.description !== "") about.push(row("Description", staged.description));
    const out: Node[] = [
      crumbs("Review", ["Microapps", { kind: "microapps" }], ["Add a microapp", { kind: "add" }]),
      ...heading(staged.name, `${staged.version} · ${staged.source.kind === "git" ? "From git" : "From a folder"}`),
      group(undefined, ...about),
    ];

    if (staged.refusal !== undefined) {
      out.push(callouts("danger", undefined, [staged.refusal]),
        foot(kit.problemFor("review") ?? el("div", "d", "Nothing was added."), cancel));
      return out;
    }

    const list = el("div", "x-setlist");
    list.append(...(staged.asks.length === 0 ? [row("Needs no permissions")] : staged.asks.map((a) => askRow(a, on[a.key] === true))));
    out.push(el("p", "s-asks-head", staged.heading), list);
    if (staged.findings.length > 0) out.push(callouts("warning", "What Lobby's check found", staged.findings.map((f) => f.message)));

    const add = button("Add", "primary", "review:add", () => {
      if (approving) return;
      approving = true;
      const keys = staged.asks.filter((a) => !a.key.startsWith("folder:") && on[a.key] === true).map((a) => a.key);
      void kit.attempt("review", async () => {
        try {
          const answer = await api.approveImport(staged.token, keys);
          if (!answer.ok) throw new Error(answer.reason);
          reviewing = undefined;
          await kit.added(answer.id);
        } finally {
          approving = false;
        }
      });
    });
    out.push(foot(kit.problemFor("review") ?? el("div", "d", "Nothing is granted before you press Add."), cancel, add));
    return out;
  }

  return {
    renderAdd,
    renderReview,
    reviewing: () => reviewing !== undefined,
    dragOver,
    dragLeave,
    drop,
  };
}
