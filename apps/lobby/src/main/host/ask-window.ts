// Lobby's own dialogs: before a direct command runs (ADR 0034), in place of the system alert, one plain sentence with
// the microapp's purpose, "Show full command" for the program, each argument and the folder, and the answer buttons;
// and when a microapp asks for a permission on the person's click (ADR 0037), the permission's label and words with
// Open settings, Don't allow and Allow. It is a window of Lobby's own, a sheet on Lobby's window, served from lobby-app://ask/ with a preload that answers
// only its own window, so no microapp can draw it, read it or click it. One dialog shows at a time; the others wait.
// Closing it, Escape, or anything but a valid answer from its own page is "Don't run", or "Don't allow".
import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import { shown, type CommandAnswer } from "./run-command";

const ASK_URL = "lobby-app://ask/";
const WIDTH = 460;
const MIN_HEIGHT = 140;
const MAX_HEIGHT = 560;

export interface AskDetails {
  kind: "command";
  title: string;
  note: string;
  lines: [string, string][];
  open: boolean;
  always: boolean;
  why: string;
}

// What the dialog shows for one command. The purpose, when the microapp gave one, finishes the sentence; then the
// command starts folded away. Without one, the sentence is Lobby's and the command starts shown. Every piece of
// text is escaped as the system alert's was, so no character can hide what it holds.
export function askDetails(name: string, argv: string[], cwd: string, noAlways: string | undefined, purpose: string | undefined, notOffered: string): AskDetails {
  const said = purpose?.trim().replace(/[.!\s]+$/u, "");
  return {
    kind: "command",
    title: said ? `${shown(name)} wants to run a command to ${shown(said)}.` : `${shown(name)} wants to run a command on this Mac.`,
    note: "It runs with your account's access.",
    // Quoted as in the size check, so an empty argument or a trailing space shows.
    lines: [["Program", shown(JSON.stringify(argv[0]))], ...argv.slice(1).map((arg) => ["Argument", shown(JSON.stringify(arg))] as [string, string]), ["Folder", shown(cwd)]],
    open: !said,
    always: noAlways === undefined,
    why: noAlways === undefined || noAlways === notOffered ? "" : noAlways,
  };
}

// A permission ask: "<name> wants to <label>", then the permission's words.
export interface PermissionDetails { kind: "permission"; title: string; note: string }
export type PermissionAnswer = "allow" | "dont-allow" | "settings";

export interface AskWindow {
  command(details: AskDetails): Promise<CommandAnswer>;
  permission(details: PermissionDetails): Promise<PermissionAnswer>;
}

export function createAskWindow(deps: { preload: string; parent(): BrowserWindow | undefined }): AskWindow {
  type Answer = CommandAnswer | PermissionAnswer;
  type Open = { details: AskDetails | PermissionDetails; window: BrowserWindow; done(answer: Answer): void; valid(choice: unknown): Answer };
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
    if (!found.window.isVisible()) found.window.show();
  });

  let queue: Promise<unknown> = Promise.resolve();
  function ask<A extends Answer>(details: AskDetails | PermissionDetails, no: A, valid: (choice: unknown) => A): Promise<A> {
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
      open.set(contents.id, { details, window, done, valid });
      // Its page goes nowhere else and opens nothing.
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.on("will-navigate", (event) => event.preventDefault());
      contents.on("render-process-gone", () => done(no));
      // Shown once its page has sized it; if the page never does, shown a second after it loads anyway, so a dialog
      // can never wait unseen and hold every later one back. Closing it is then Don't run.
      contents.once("did-finish-load", () => {
        setTimeout(() => { if (!window.isDestroyed() && !window.isVisible()) window.show(); }, 1000);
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
  };
}
