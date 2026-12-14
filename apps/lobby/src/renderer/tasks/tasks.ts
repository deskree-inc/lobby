// The task view's page (plan Task 13): every pending ask of the tasks microapps and drafts start, each saying which
// microapp started its task, with Deny and Allow. An ask's tool and summary go on the page as text, never as markup, and
// the page keeps nothing. It starts no task of its own (ADR 0051).
interface PermissionAsk { id: string; taskId: string; toolName: string; summary: string; startedBy?: string }
interface TasksApi {
  onPermissions(cb: (pending: PermissionAsk[]) => void): () => void;
  answerPermission(id: string, allow: boolean): Promise<void>;
  close(): void;
}

const api = (window as unknown as { lobbyTasks: TasksApi }).lobbyTasks;
const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

const none = $<HTMLElement>(".t-none");
const asksBox = $<HTMLElement>(".t-asks");
const askTemplate = $<HTMLTemplateElement>(".t-ask-template");

let pending: PermissionAsk[] = [];
const shown = new Map<string, HTMLElement>();   // the asks on the page, by id

// The main process's short sentence, without Electron's wrapping.
const reason = (error: unknown) =>
  String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");

// One prompt per pending ask, as long as the ask is pending (decision 9). Each says who started its task before the
// question and its Allow: "You" only for an ask with no startedBy, and "the microapp" before any name, so no name can
// pass for the person.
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
    const failed = document.createElement("p");
    failed.className = "t-failed";
    failed.hidden = true;
    el.append(failed);
    const answer = (allow: boolean) => {
      for (const button of el.querySelectorAll("button")) button.disabled = true;
      failed.hidden = true;
      api.answerPermission(ask.id, allow).catch((error: unknown) => {
        failed.textContent = reason(error);
        failed.hidden = false;
        for (const button of el.querySelectorAll("button")) button.disabled = false;
      });
    };
    el.querySelector(".t-allow")!.addEventListener("click", () => answer(true));
    el.querySelector(".t-deny")!.addEventListener("click", () => answer(false));
    shown.set(ask.id, el);
    asksBox.append(el);
  }
  none.hidden = pending.length > 0;
}

$<HTMLButtonElement>(".t-close-view").addEventListener("click", () => api.close());

api.onPermissions((asks) => {
  pending = asks;
  showAsks();
});
