// Lobby's own dialogs: before a direct command runs (ADR 0034, as amended by 0038 and by the product owner's decision
// of 2026-12-09, issue #281), Lobby's sentence, the microapp's purpose after "It says:", a line on whose access it runs
// with, the program and each argument folded under "Show command" only when Always is offered, and the answer buttons;
// when a microapp asks for a permission on the person's click (ADR 0037), the permission's label and words with
// Open settings, Don't allow and Allow; and before Lobby starts a launch.json entry it has no approval for (issue #294),
// "<microapp> wants to start <entry> in <folder>.", the program, each argument and each variable's name under a closed
// "Show command", with Don't start and Start; and the first time a microapp opens a session (ADR 0053), with Not now
// and Allow; and when a microapp asks to join a session on the person's click (ADR 0062), Lobby's join box, where the
// person pastes an invitation and gives their name, with Cancel and Join; and the two dialogs that pair computers
// (ADR 0095), one showing a code until the other computer has used it, one asking for that code. It is a window of Lobby's own, a sheet on Lobby's window, served from lobby-app://ask/ with a preload that
// answers only its own window, so no microapp can draw it, read it or click it. One dialog shows at a time; the others
// wait. Closing it, Escape, or anything but a valid answer from its own page is "Don't run", "Don't allow", "Don't
// start", "Not now" or "Cancel". The join box's answer is the text and name typed in its own page, which no microapp
// sees.
import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import type { DeskCodeDetails, DeskJoinAnswer, DeskJoinDetails } from "../desk/desk";
import type { ServerDetails } from "../servers/approvals";
import type { JoinBoxAnswer, JoinBoxDetails } from "../sessions/join-box";
import type { AskDetails, CommandAnswer } from "./run-command";

const ASK_URL = "lobby-app://ask/";
const WIDTH = 460;
const MIN_HEIGHT = 140;
const MAX_HEIGHT = 560;

// A permission ask: "<name> wants to <label>", then the permission's words.
export interface PermissionDetails { kind: "permission"; title: string; note: string }
export type PermissionAnswer = "allow" | "dont-allow" | "settings";
// The first time a microapp opens a session (decision 17): the sentence, the address notice under it when there is
// one, and Not now with Allow, or with Continue when only the notice is asked.
export interface SessionDetails { kind: "session"; title: string; note: string; yes: "Allow" | "Continue" }
export type SessionAnswer = "allow" | "not-now";
export type ServerAnswer = "start" | "dont-start";

export interface AskWindow {
  command(details: AskDetails): Promise<CommandAnswer>;
  permission(details: PermissionDetails): Promise<PermissionAnswer>;
  server(details: ServerDetails): Promise<ServerAnswer>;
  session(details: SessionDetails): Promise<SessionAnswer>;
  join(details: JoinBoxDetails): Promise<JoinBoxAnswer>;
  deskCode(details: DeskCodeDetails, over: Promise<void>): Promise<void>;   // closes by itself once over
  deskJoin(details: DeskJoinDetails): Promise<DeskJoinAnswer>;
}

// The join box's answer: exactly { text, name }, both strings of a bounded length; anything else is Cancel.
const MAX_JOIN_TEXT = 8192;
const MAX_JOIN_NAME = 400;
function joinAnswer(choice: unknown): JoinBoxAnswer {
  if (typeof choice !== "object" || choice === null || Array.isArray(choice)) return "cancel";
  const { text, name } = choice as Record<string, unknown>;
  if (Object.keys(choice).length !== 2 || typeof text !== "string" || typeof name !== "string") return "cancel";
  if (text.length > MAX_JOIN_TEXT || name.length > MAX_JOIN_NAME) return "cancel";
  return { text, name };
}

// quiet: the end-to-end tests' quiet mode, where the dialog is shown without taking focus from the person.
export function createAskWindow(deps: { preload: string; parent(): BrowserWindow | undefined; quiet?: boolean }): AskWindow {
  const reveal = (w: BrowserWindow) => (deps.quiet ? w.showInactive() : w.show());
  type Answer = CommandAnswer | PermissionAnswer | ServerAnswer | SessionAnswer | JoinBoxAnswer;
  type Details = AskDetails | PermissionDetails | ServerDetails | SessionDetails | JoinBoxDetails | DeskCodeDetails | DeskJoinDetails;
  type Open = { details: Details; window: BrowserWindow; done(answer: Answer): void; valid(choice: unknown): Answer };
  const open = new Map<number, Open>();
  // Only the dialog's own window, and only its main frame.
  const of = (event: IpcMainInvokeEvent): Open | undefined => {
    const found = open.get(event.sender.id);
    return found && event.senderFrame === event.sender.mainFrame ? found : undefined;
  };

  ipcMain.handle("ask:details", (event) => of(event)?.details);
  ipcMain.handle("ask:answer", (event, choice: unknown) => {
    const found = of(event);
    if (!found) return;
    found.done(found.valid(choice));
  });
  ipcMain.handle("ask:fit", (event, height: unknown) => {
    const found = of(event);
    if (!found || typeof height !== "number" || !Number.isFinite(height)) return;
    found.window.setContentSize(WIDTH, Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.ceil(height))));
    if (!found.window.isVisible()) reveal(found.window);
  });

  let queue: Promise<unknown> = Promise.resolve();
  function ask<A extends Answer>(details: Details, no: A, valid: (choice: unknown) => A, over?: Promise<void>): Promise<A> {
    const asked = queue.then(() => new Promise<A>((resolve) => {
      const parent = deps.parent();
      const window = new BrowserWindow({
        ...(parent && !parent.isDestroyed() ? { parent, modal: true } : {}),
        show: false, width: WIDTH, height: MIN_HEIGHT, useContentSize: true,
        resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
        // Dark --lobby-color-surface-raised, painted before the page's stylesheet has loaded.
        backgroundColor: "#1a1a1a",
        webPreferences: { preload: deps.preload, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
      });
      const contents = window.webContents;
      let settled = false;
      const done = (answer: Answer) => {
        if (settled) return;
        settled = true;
        open.delete(contents.id);
        if (!window.isDestroyed()) window.destroy();
        resolve(answer as A);
      };
      void over?.then(() => done(no));
      open.set(contents.id, { details, window, done, valid });
      // Its page goes nowhere else and opens nothing.
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.on("will-navigate", (event) => event.preventDefault());
      contents.on("render-process-gone", () => done(no));
      // Shown once its page has sized it; if the page never does, shown a second after it loads anyway, so a dialog
      // can never wait unseen and hold every later one back. Closing it is then Don't run.
      contents.once("did-finish-load", () => {
        setTimeout(() => { if (!window.isDestroyed() && !window.isVisible()) reveal(window); }, 1000);
      });
      // Its own page failed to load (not a navigation it was stopped from making): nothing to answer with.
      contents.on("did-fail-load", (_event, code, _text, _url, isMainFrame) => { if (isMainFrame && code !== -3) done(no); });
      window.on("closed", () => done(no));
      contents.loadURL(ASK_URL).catch(() => done(no));
    }));
    queue = asked.catch(() => undefined);
    return asked;
  }
  return {
    command: (details) => ask<CommandAnswer>(details, "dont-run", (choice) =>
      choice === "run-once" || (choice === "always" && details.always) ? choice : "dont-run"),
    permission: (details) => ask<PermissionAnswer>(details, "dont-allow", (choice) =>
      choice === "allow" || choice === "settings" ? choice : "dont-allow"),
    server: (details) => ask<ServerAnswer>(details, "dont-start", (choice) => (choice === "start" ? "start" : "dont-start")),
    session: (details) => ask<SessionAnswer>(details, "not-now", (choice) => (choice === "allow" ? "allow" : "not-now")),
    join: (details) => ask<JoinBoxAnswer>(details, "cancel", joinAnswer),
    deskCode: (details, over) => ask<"cancel">(details, "cancel", () => "cancel", over).then(() => undefined),
    deskJoin: (details) => ask<DeskJoinAnswer>(details, "cancel", joinAnswer),
  };
}
