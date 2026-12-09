// Lobby's own dialog before a direct command runs (ADR 0034), or when a microapp asks for a permission (ADR 0037).
// The main process hands it what to show; the page draws it with text only and sends back one answer. "Don't run" or
// "Don't allow" has the focus, and Escape or closing the window is that answer. The buttons that say yes wait half a
// second after the dialog shows, so a click meant for the microapp's page cannot land on one.
type Permission = { kind: "permission"; title: string; note: string };
type Details = Permission | {
  kind: "command";
  title: string;              // "<name> wants to run a command to <purpose>." or, with no purpose, "… on this Mac."
  note: string;               // Lobby's own line under it
  lines: [string, string][];  // label and value: the program, each argument and the folder, escaped
  open: boolean;              // the command starts shown, when the microapp gave no purpose
  always: boolean;            // "Always run" is offered
  why: string;                // why it is not, when it is not
};
type Choice = "dont-run" | "run-once" | "always" | "dont-allow" | "allow" | "settings";
type Ask = {
  details(): Promise<Details | undefined>;
  answer(choice: Choice): Promise<void>;
  fit(height: number): Promise<void>;
};
const ask = (window as unknown as { lobbyAsk: Ask }).lobbyAsk;
const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const toggle = byId<HTMLButtonElement>("a-toggle");
const command = byId<HTMLDivElement>("a-command");
const buttons = { dont: byId<HTMLButtonElement>("a-dont"), once: byId<HTMLButtonElement>("a-once"), always: byId<HTMLButtonElement>("a-always-btn") };
const ARM_MS = 500;

let answered = false;
function answer(choice: Choice): void {
  if (answered) return;
  answered = true;
  void ask.answer(choice);
}

const fit = () => ask.fit(Math.ceil(document.querySelector("main")!.getBoundingClientRect().height));

function show(open: boolean): Promise<void> {
  command.hidden = !open;
  toggle.setAttribute("aria-expanded", String(open));
  toggle.textContent = open ? "Hide full command" : "Show full command";
  return fit();
}

async function start(): Promise<void> {
  const d = await ask.details();
  if (!d) {
    answer("dont-run");
    return;
  }
  byId("a-title").textContent = d.title;
  byId("a-note").textContent = d.note;
  if (d.kind === "permission") {
    await askPermission(d);
    return;
  }
  byId("a-lines").replaceChildren(...d.lines.flatMap(([label, value]) => {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    return [dt, dd];
  }));
  const why = byId("a-why");
  why.hidden = d.always || d.why === "";
  why.textContent = d.why === "" ? "" : `Always run isn't offered because ${d.why}.`;
  buttons.always.hidden = !d.always;
  byId("a-always").hidden = !d.always;

  toggle.addEventListener("click", () => void show(command.hidden !== false));
  buttons.dont.addEventListener("click", () => answer("dont-run"));
  buttons.once.addEventListener("click", () => answer("run-once"));
  buttons.always.addEventListener("click", () => answer("always"));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") answer("dont-run");
  });

  // Not yet: the person's click that started this may still be on its way. Counted from when the window shows, which
  // is once it has its size.
  for (const b of [buttons.once, buttons.always]) b.disabled = true;
  await show(d.open);
  buttons.dont.focus();
  setTimeout(() => {
    for (const b of [buttons.once, buttons.always]) b.disabled = false;
  }, ARM_MS);
}

// A permission: its label in the title, its words under it, then Open settings, Don't allow and Allow.
async function askPermission(d: Permission): Promise<void> {
  document.title = "Allow a permission?";
  toggle.hidden = true;
  byId("a-command-actions").hidden = true;
  byId("a-permission-actions").hidden = false;
  const settings = byId<HTMLButtonElement>("a-settings");
  const dont = byId<HTMLButtonElement>("a-dont-allow");
  const allow = byId<HTMLButtonElement>("a-allow");
  settings.addEventListener("click", () => answer("settings"));
  dont.addEventListener("click", () => answer("dont-allow"));
  allow.addEventListener("click", () => answer("allow"));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") answer("dont-allow");
  });
  allow.disabled = true;
  await fit();
  dont.focus();
  setTimeout(() => { allow.disabled = false; }, ARM_MS);
}

void start();
