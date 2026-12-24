// Lobby's own dialog before a direct command runs (ADR 0034, as amended by 0038 and by the product owner's decision of
// 2026-12-09, issue #281), when a microapp asks for a permission (ADR 0037), or before Lobby starts a launch.json entry
// it has no approval for (issue #294), the first time a microapp opens a session (ADR 0053), or the join box a microapp
// asks for on the person's click (ADR 0062), where the person pastes an invitation and gives their name. The main process hands
// it what to show; the page draws it with text only and sends back one answer. "Don't run", "Don't allow", "Don't start"
// or "Not now" has the focus (in the join box, a field), and Escape or closing the window is that answer. The buttons that say yes wait half a
// second after the dialog shows, so a click meant for the microapp's page cannot land on one.
type Permission = { kind: "permission"; title: string; note: string };
type Server = {
  kind: "server";
  title: string;              // "<microapp> wants to start <entry> in <folder name>."
  note: string;               // Lobby's own line under it
  command: [string, string][]; // label and value: the program, each argument and each variable's name, escaped
};
type Session = { kind: "session"; title: string; note: string; yes: "Allow" | "Continue" };
// What the person typed comes back as it was, with Lobby's words on why the last try was refused.
type Join = { kind: "join"; title: string; text: string; name: string; error: string };
// The two dialogs that pair computers (ADR 0095).
type DeskCode = { kind: "desk-code"; title: string; note: string; code: string };
type DeskJoin = { kind: "desk-join"; title: string; note: string; text: string; address: string; error: string };
type Details = Permission | Server | Session | Join | DeskCode | DeskJoin | {
  kind: "command";
  title: string;              // "<name> wants to run a command." or, with no purpose, "… on this Mac."
  says?: string;              // "It says: <purpose>.", the microapp's own words, when it gave a purpose
  note: string;               // Lobby's own line under it
  always: boolean;            // "Always run" is offered
  command?: [string, string][]; // only when Always is offered: label and value, the program and each argument, escaped
};
type Choice = "dont-run" | "run-once" | "always" | "dont-allow" | "allow" | "settings" | "dont-start" | "start" | "not-now" | "cancel"
  | { text: string; name: string };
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

// "Show command" opens the command and "Hide command" closes it; the window is fitted to it each time.
function show(open: boolean): Promise<void> {
  command.hidden = !open;
  toggle.setAttribute("aria-expanded", String(open));
  toggle.textContent = open ? "Hide command" : "Show command";
  return fit();
}

// The command's lines, label and value, by text only, under a "Show command" that starts closed.
function offerCommand(lines: [string, string][]): void {
  byId("a-lines").replaceChildren(...lines.flatMap(([label, value]) => {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    return [dt, dd];
  }));
  toggle.hidden = false;
  toggle.addEventListener("click", () => void show(command.hidden !== false));
}

async function start(): Promise<void> {
  const d = await ask.details();
  if (!d) {
    answer("dont-run");
    return;
  }
  byId("a-title").textContent = d.title;
  byId("a-note").textContent = d.kind === "join" ? "" : d.note;
  if (d.kind === "permission") {
    await askPermission(d);
    return;
  }
  if (d.kind === "server") {
    await askServer(d);
    return;
  }
  if (d.kind === "session") {
    await askSession(d);
    return;
  }
  if (d.kind === "join") {
    await askJoin(d);
    return;
  }
  if (d.kind === "desk-code") {
    await showDeskCode(d);
    return;
  }
  if (d.kind === "desk-join") {
    await askDeskJoin(d);
    return;
  }
  if (d.says) {
    const says = byId("a-says");
    says.textContent = d.says;
    says.hidden = false;
  }
  if (d.command) offerCommand(d.command);
  buttons.always.hidden = !d.always;

  buttons.dont.addEventListener("click", () => answer("dont-run"));
  buttons.once.addEventListener("click", () => answer("run-once"));
  buttons.always.addEventListener("click", () => answer("always"));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") answer("dont-run");
  });

  // Not yet: the person's click that started this may still be on its way. Counted from when the window shows, which
  // is once it has its size.
  for (const b of [buttons.once, buttons.always]) b.disabled = true;
  await fit();
  // (focused, so Enter and Tab start from it, but with no ring till a key is pressed)
  buttons.dont.focus({ focusVisible: false });
  setTimeout(() => {
    for (const b of [buttons.once, buttons.always]) b.disabled = false;
  }, ARM_MS);
}

// A permission: its label in the title, its words under it, then Open settings, Don't allow and Allow.
async function askPermission(d: Permission): Promise<void> {
  document.title = "Allow a permission?";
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
  dont.focus({ focusVisible: false });
  setTimeout(() => { allow.disabled = false; }, ARM_MS);
}

// A server start: the sentence, Lobby's line, the program, each argument and each variable's name under a closed "Show
// command", then Don't start and Start.
async function askServer(d: Server): Promise<void> {
  document.title = "Start a server?";
  byId("a-command-actions").hidden = true;
  byId("a-server-actions").hidden = false;
  offerCommand(d.command);
  const dont = byId<HTMLButtonElement>("a-dont-start");
  const go = byId<HTMLButtonElement>("a-start");
  dont.addEventListener("click", () => answer("dont-start"));
  go.addEventListener("click", () => answer("start"));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") answer("dont-start");
  });
  go.disabled = true;
  await fit();
  dont.focus({ focusVisible: false });
  setTimeout(() => { go.disabled = false; }, ARM_MS);
}

// The first time a microapp opens a session: the sentence, the address notice when there is one, then Not now and
// Allow (or Continue, when only the notice is asked).
async function askSession(d: Session): Promise<void> {
  document.title = "Open a session?";
  byId("a-command-actions").hidden = true;
  byId("a-session-actions").hidden = false;
  byId("a-note").hidden = d.note === "";
  const no = byId<HTMLButtonElement>("a-not-now");
  const yes = byId<HTMLButtonElement>("a-open");
  yes.textContent = d.yes === "Continue" ? "Continue" : "Allow";
  no.addEventListener("click", () => answer("not-now"));
  yes.addEventListener("click", () => answer("allow"));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") answer("not-now");
  });
  yes.disabled = true;
  await fit();
  no.focus({ focusVisible: false });
  setTimeout(() => { yes.disabled = false; }, ARM_MS);
}

// A microapp's join box: the invitation and the name, why the last try was refused, then Cancel and Join. Enter in the
// name field is Join. The invitation field has the focus, or the name field when the invitation is there and the name
// is empty. The dialog is described by the refusal, so a screen reader says why the last try was refused.
async function askJoin(d: Join): Promise<void> {
  document.title = "Join a session";
  byId("a-command-actions").hidden = true;
  byId("a-note").hidden = true;
  await joinFields({ text: d.text, name: d.name, error: d.error });
}

// The two fields, why the last try was refused, then Cancel and Join, for either join box.
async function joinFields(d: { text: string; name: string; error: string }): Promise<void> {
  byId("a-join").hidden = false;
  byId("a-join-actions").hidden = false;
  document.querySelector("main")!.setAttribute("aria-describedby", "a-join-error");
  const text = byId<HTMLTextAreaElement>("a-join-text");
  const name = byId<HTMLInputElement>("a-join-name");
  const error = byId("a-join-error");
  text.value = d.text;
  name.value = d.name;
  error.textContent = d.error;
  error.hidden = d.error === "";
  const cancel = byId<HTMLButtonElement>("a-cancel");
  const go = byId<HTMLButtonElement>("a-join-go");
  const join = () => { if (!go.disabled) answer({ text: text.value, name: name.value }); };
  cancel.addEventListener("click", () => answer("cancel"));
  go.addEventListener("click", join);
  name.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.isComposing) join(); });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") answer("cancel");
  });
  go.disabled = true;
  await fit();
  (d.text !== "" && d.name.trim() === "" ? name : text).focus();
  setTimeout(() => { go.disabled = false; }, ARM_MS);
}

// The code another computer joins with. Lobby closes this by itself once it was used; Cancel stops waiting.
async function showDeskCode(d: DeskCode): Promise<void> {
  document.title = "Add a computer";
  byId("a-command-actions").hidden = true;
  byId("a-code-actions").hidden = false;
  const code = byId("a-code");
  code.textContent = d.code;
  code.hidden = false;
  const cancel = byId<HTMLButtonElement>("a-code-cancel");
  cancel.addEventListener("click", () => answer("cancel"));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") answer("cancel");
  });
  await fit();
  cancel.focus({ focusVisible: false });
}

// The code shown on the other computer, and its address for a network where Lobby cannot find it by itself.
async function askDeskJoin(d: DeskJoin): Promise<void> {
  document.title = "Join another computer";
  byId("a-command-actions").hidden = true;
  byId("a-join-text-label").textContent = "Code";
  byId("a-join-name-label").textContent = "Address (only if Lobby can't find it)";
  const text = byId<HTMLTextAreaElement>("a-join-text");
  text.rows = 1;
  text.maxLength = 40;
  text.placeholder = "XXXXX-XXXXX";
  byId<HTMLInputElement>("a-join-name").placeholder = "192.168.1.20";
  // One line, so Enter is Join here too.
  text.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    byId<HTMLButtonElement>("a-join-go").click();
  });
  await joinFields({ text: d.text, name: d.address, error: d.error });
  if (d.text !== "") text.focus();
}

void start();
