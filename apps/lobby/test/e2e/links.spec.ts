import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { writeInvitation } from "../../src/main/sessions/invitation";
import { newSessionKey } from "../../src/main/sessions/seal";
import { launchLobby } from "./launch-lobby";

// Invitation links (stage 4 Task 108). Every launch names temp folders for the profile, the microapps and the Claude Code
// settings, so the single-instance lock it takes is keyed on a profile no real Lobby uses. Nothing registers anything
// with the system: an unpackaged app never does. The invitations name a made-up relay that nothing contacts.
const LOBBY = path.join(__dirname, "../..");
const fixtures = path.join(__dirname, "../fixtures/microapps");
// The Electron executable, from the package itself, as Playwright finds it.
const ELECTRON = require("electron") as unknown as string;
const SETTINGS_URL = "lobby-app://settings/";
const RELAY = "wss://relay.example.com/lobby";
const WAIT = { timeout: 15_000 };

let temps: string[] = [];
let env: Record<string, string>;
let app: ElectronApplication | undefined;
let second: ChildProcess | undefined;

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

test.beforeEach(() => {
  const microapps = path.join(temp("lobby-e2e-microapps-"), "microapps");
  fs.cpSync(fixtures, microapps, { recursive: true });
  env = {
    ...process.env as Record<string, string>,
    // One temp home folder for the app and the second start spawned below, as launchLobby would give the app alone.
    HOME: temp("lobby-e2e-home-"),
    LOBBY_USER_DATA: temp("lobby-e2e-"),
    LOBBY_MICROAPPS_DIR: microapps,
    LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
  };
});

test.afterEach(async () => {
  if (second && second.exitCode === null && second.signalCode === null) second.kill();
  second = undefined;
  await app?.close();
  app = undefined;
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

// An invitation as a host's Lobby writes it, and its key as text, which must never reach a page.
function invitation(id: string, name: string) {
  const key = newSessionKey();
  const text = writeInvitation({ relay: RELAY, session: randomBytes(16).toString("hex"), key, microapp: { id, name, digest: "d".repeat(64) } });
  return { text, keyText: Buffer.from(key.bytes).toString("base64url") };
}

// The id of the contents on the settings site, or undefined when there is none.
const settingsId = () => app!.evaluate(({ webContents }, url) =>
  webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))?.id, SETTINGS_URL);

// Runs code in the settings view's page; a promise it gives is awaited there.
const inView = <T>(id: number, code: string): Promise<T> => app!.evaluate(({ webContents }, [wcId, js]) => {
  const contents = webContents.fromId(wcId as number);
  if (!contents) throw new Error("the settings view is gone");
  return contents.executeJavaScript(js as string);
}, [id, code] as const) as Promise<T>;

// The settings view, opened by Lobby itself, is ready once its page holds window.lobbySettings.
async function ready(): Promise<number> {
  let id: number | undefined;
  await expect.poll(async () => {
    id = await settingsId();
    if (id === undefined) return "none";
    return inView<string>(id, "typeof window.lobbySettings").catch(() => "loading");
  }, WAIT).toBe("object");
  return id!;
}

const pendingInvitation = (id: number) => inView<unknown>(id, "window.lobbySettings.sessions.pendingInvitation()");

test("a link given on the command line is pending after start", async () => {
  const { text, keyText } = invitation("linked-notes", "Linked notes");
  app = await launchLobby({ args: [".", text], env });
  await app.firstWindow();

  const id = await ready();
  const answer = await pendingInvitation(id);
  expect(answer).toEqual({ ok: true, microapp: { id: "linked-notes", name: "Linked notes" }, relayHost: "relay.example.com", have: false,
    token: expect.stringMatching(/^[0-9a-f]{32}$/) });
  const json = JSON.stringify(answer);
  for (const secret of [keyText, text, RELAY]) expect(json).not.toContain(secret);
});

test("a second start with a link hands it to the running Lobby and exits", async () => {
  app = await launchLobby({ args: ["."], env });
  await app.firstWindow();
  expect(await settingsId()).toBeUndefined();

  // Spawned directly, with the same profile and in quiet mode as launchLobby would: Playwright's launcher adds
  // debugging ports of its own, and fails on a process that exits at once, which is what this one must do.
  const { text, keyText } = invitation("handed-notes", "Handed notes");
  const child = spawn(ELECTRON, [LOBBY, text], { env: { ...env, LOBBY_E2E_QUIET: "1" }, stdio: ["ignore", "pipe", "ignore"] });
  second = child;
  let stdout = "";
  child.stdout!.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  const code = await new Promise<number | null>((resolve) => child.on("close", (c) => resolve(c)));
  expect(code).toBe(0);
  // The second start made no window of its own.
  expect(stdout).not.toContain("first-paint");

  const id = await ready();
  const answer = await pendingInvitation(id);
  expect(answer).toMatchObject({ ok: true, microapp: { id: "handed-notes", name: "Handed notes" } });
  expect(JSON.stringify(answer)).not.toContain(keyText);
});
