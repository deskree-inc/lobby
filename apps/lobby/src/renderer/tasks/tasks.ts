// The task view's page (plan Task 13): a folder, a mode and a harness, then a prompt box whose first Send opens a
// session and whose later ones prompt it again. Everything a harness sends (its text, a tool's name and status, an
// error, an ask's tool and summary) and the chosen path go on the page as text, never as markup, and the page keeps
// nothing. The main process sends every pending ask; this page shows each of them, whoever started its task, saying who
// did, and its output shows only the tasks it started.
type HarnessId = "claude-code" | "cursor";
type Mode = "read-only" | "acting";
type TaskEvent =
  | { type: "text"; text: string }
  | { type: "tool"; id: string; name: string; status: "started" | "completed" | "failed" }
  | { type: "done"; outcome: "completed" | "cancelled" | "failed"; error?: string };
interface PermissionAsk { id: string; taskId: string; toolName: string; summary: string; startedBy?: string }
interface TasksApi {
  openSession(harness: HarnessId, req: { cwd: string; mode: Mode }): Promise<string>;
  prompt(session: string, text: string): Promise<string>;
  onTaskEvent(cb: (taskId: string, e: TaskEvent) => void): () => void;
  cancelTask(taskId: string): Promise<void>;
  closeSession(session: string): Promise<void>;
  onPermissions(cb: (pending: PermissionAsk[]) => void): () => void;
  answerPermission(id: string, allow: boolean): Promise<void>;
  chooseFolder(): Promise<string | null>;
  close(): void;
}

const api = (window as unknown as { lobbyTasks: TasksApi }).lobbyTasks;
const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

const HARNESS_NAMES: Record<HarnessId, string> = { "claude-code": "Claude Code", cursor: "Cursor" };

const folderButton = $<HTMLButtonElement>(".t-folder");
const pathText = $<HTMLElement>(".t-path");
const modeGroup = $<HTMLElement>(".t-mode");
const harnessGroup = $<HTMLElement>(".t-harness");
const output = $<HTMLElement>(".t-output");
const asksBox = $<HTMLElement>(".t-asks");
const promptBox = $<HTMLInputElement>(".t-prompt");
const sendButton = $<HTMLButtonElement>(".t-send");
const cancelButton = $<HTMLButtonElement>(".t-cancel");
const endButton = $<HTMLButtonElement>(".t-end");
const askTemplate = $<HTMLTemplateElement>(".t-ask-template");

let folder: string | null = null;
let mode: Mode = "read-only";
let harness: HarnessId = "claude-code";
let session: string | null = null;
let running: string | null = null;     // the task id of the turn that runs now
let sending = false;                   // from Send until the turn's id is known
const ours = new Set<string>();        // every task this page started
// Events that arrived for a task id not known yet, while a prompt was being sent.
let early: [string, TaskEvent][] = [];
let pending: PermissionAsk[] = [];
const shown = new Map<string, HTMLElement>();   // the asks on the page, by id

// The main process's short sentence, without Electron's wrapping.
const reason = (error: unknown) =>
  String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");

function line(text: string, kind?: "tool" | "ok" | "wait"): void {
  const div = document.createElement("div");
  if (kind) div.className = kind;
  div.textContent = text;
  output.append(div);
  output.scrollTop = output.scrollHeight;
}

// What may be used now: the setup is locked while a session is open, and the box and Send while a turn is on its way.
function update(): void {
  const busy = sending || running !== null;
  const locked = session !== null || sending;
  folderButton.disabled = locked;
  for (const group of [modeGroup, harnessGroup]) group.setAttribute("aria-disabled", String(locked));
  promptBox.disabled = busy;
  sendButton.disabled = busy || (folder === null && session === null);
  cancelButton.disabled = running === null;
  endButton.disabled = session === null || sending;
}

// A group of radios made of spans, as a radio group behaves: Tab reaches the one picked, the arrow keys move to the next
// or previous one and pick it, wrapping round, and a click or Enter or Space picks one. A locked group picks nothing.
function radios<T extends string>(group: HTMLElement, onPick: (value: T) => void): void {
  const items = [...group.querySelectorAll<HTMLElement>("[role=radio]")];
  const pick = (item: HTMLElement) => {
    if (group.getAttribute("aria-disabled") === "true") return;
    for (const other of items) {
      const on = other === item;
      other.classList.toggle("on", on);
      other.querySelector(".c-radio")?.classList.toggle("on", on);
      other.setAttribute("aria-checked", String(on));
      other.tabIndex = on ? 0 : -1;
    }
    onPick(item.dataset.value as T);
  };
  for (const item of items) {
    item.addEventListener("click", () => pick(item));
    item.addEventListener("keydown", (event) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (step === undefined && event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      if (step === undefined) return pick(item);
      if (group.getAttribute("aria-disabled") === "true") return;
      const next = items[(items.indexOf(item) + step + items.length) % items.length]!;
      pick(next);
      next.focus();
    });
  }
  pick(items[0]!);
}

function showEvent(e: TaskEvent): void {
  if (e.type === "text") line(e.text);
  else if (e.type === "tool") line(`${e.name}: ${e.status}`, "tool");
  else {
    line(`done: ${e.outcome}`, e.outcome === "completed" ? "ok" : undefined);
    if (e.error !== undefined) line(`error: ${e.error}`);
  }
}

function onEvent(taskId: string, e: TaskEvent): void {
  if (!ours.has(taskId)) {
    if (sending) early.push([taskId, e]);
    return;
  }
  showEvent(e);
  if (e.type === "done" && running === taskId) {
    running = null;
    update();
    // The box had the keyboard until it was disabled for the turn: it gets it back.
    if (document.activeElement === document.body) promptBox.focus();
  }
}

// One prompt per pending ask of every task Lobby started, as long as the ask is pending (decision 9). Each says who
// started its task before the question and its Allow: "You" only for an ask with no startedBy, and "the microapp" before
// any name, so no name can pass for the person.
function showAsks(): void {
  const ids = new Set(pending.map((a) => a.id));
  for (const [id, el] of shown) {
    if (ids.has(id)) continue;
    el.remove();
    shown.delete(id);
  }
  for (const ask of pending) {
    if (shown.has(ask.id)) continue;
    const el = (askTemplate.content.firstElementChild as HTMLElement).cloneNode(true) as HTMLElement;
    const heading = el.querySelector("h3")!;
    heading.textContent = `Allow ${ask.toolName}?`;
    const head = document.createElement("div");
    head.className = "t-head";
    const who = document.createElement("span");
    who.className = "t-who";
    const name = document.createElement("b");
    name.textContent = ask.startedBy ?? "You";
    who.append(ask.startedBy === undefined ? "Started by " : "Started by the microapp ", name);
    heading.replaceWith(head);
    head.append(who, heading);
    el.querySelector(".t-summary")!.textContent = ask.summary;
    const answer = (allow: boolean) => {
      for (const button of el.querySelectorAll("button")) button.disabled = true;
      api.answerPermission(ask.id, allow).catch((error: unknown) => {
        line(`error: ${reason(error)}`);
        for (const button of el.querySelectorAll("button")) button.disabled = false;
      });
    };
    el.querySelector(".t-allow")!.addEventListener("click", () => answer(true));
    el.querySelector(".t-deny")!.addEventListener("click", () => answer(false));
    shown.set(ask.id, el);
    asksBox.append(el);
  }
}

async function send(): Promise<void> {
  const text = promptBox.value;
  if (sending || running !== null || text.trim() === "") return;
  if (session === null && folder === null) return;
  sending = true;
  update();
  try {
    if (session === null) session = await api.openSession(harness, { cwd: folder!, mode });
    const taskId = await api.prompt(session, text);
    ours.add(taskId);
    running = taskId;
    promptBox.value = "";
  } catch (error) {
    line(`error: ${reason(error)}`);
  } finally {
    sending = false;
    const held = early;
    early = [];
    update();
    for (const [taskId, e] of held) onEvent(taskId, e);
    showAsks();
  }
}

folderButton.addEventListener("click", async () => {
  try {
    const chosen = await api.chooseFolder();
    if (chosen === null || session !== null) return;
    folder = chosen;
    pathText.textContent = chosen;
    update();
  } catch (error) {
    line(`error: ${reason(error)}`);
  }
});
radios<Mode>(modeGroup, (value) => {
  mode = value;
});
radios<HarnessId>(harnessGroup, (value) => {
  harness = value;
});
sendButton.addEventListener("click", () => void send());
promptBox.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.isComposing) void send();
});
cancelButton.addEventListener("click", () => {
  if (running !== null) api.cancelTask(running).catch((error: unknown) => line(`error: ${reason(error)}`));
});
// Close ends the session; the harness, folder and mode can be changed again.
endButton.addEventListener("click", async () => {
  if (session === null) return;
  const closing = session;
  try {
    await api.closeSession(closing);
  } catch (error) {
    line(`error: ${reason(error)}`);
  }
  session = null;
  running = null;
  line(`${HARNESS_NAMES[harness]} session closed`, "wait");
  update();
});
$<HTMLButtonElement>(".t-close-view").addEventListener("click", () => api.close());

api.onTaskEvent(onEvent);
api.onPermissions((asks) => {
  pending = asks;
  showAsks();
});
update();
