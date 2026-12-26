import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron, expect, type ElectronApplication } from "@playwright/test";

type LaunchOptions = NonNullable<Parameters<typeof _electron.launch>[0]>;

// End-to-end launches of Lobby go through here, in the test-only quiet mode: its windows open without taking the front
// from the person at the machine. A test that truly needs real focus passes `{ quiet: false }`, with a comment saying
// why; its app then has no LOBBY_E2E_QUIET at all, whatever this process exported. The starts Playwright cannot make
// set LOBBY_E2E_QUIET=1 themselves: the spawned second starts that hand over a link (links.spec.ts, sessions.spec.ts)
// and check mode's spawns of the app and of `lobby check --tools` (check-mode.spec.ts, template.spec.ts).
// Each launch also gets a new temp home folder, removed once the app has exited, so nothing Lobby reads or writes
// under the home folder (the lobby command in ~/.local/bin, the shell's profile) is the real one. A test that passes a
// HOME of its own keeps it.
// LOBBY_E2E_LOCAL_NAMES=1 says that every .local name is this machine. A direct connection offers its addresses as made-up
// .local names, and macOS 15 looks those up only for an app that a person let reach the local network. On a build machine
// nobody can, so every direct connection there would end on the relay. Every Lobby of a test runs on one machine, so
// this machine's address is the right answer to each of them.
const localNames = () => {
  const address = Object.values(os.networkInterfaces()).flat().find((a) => a?.family === "IPv4" && !a.internal)?.address;
  if (address === undefined) throw new Error("LOBBY_E2E_LOCAL_NAMES: this machine has no address of its own");
  return `--host-resolver-rules=MAP *.local ${address}`;
};

export async function launchLobby(options: LaunchOptions, { quiet = true }: { quiet?: boolean } = {}): Promise<ElectronApplication> {
  const env: Record<string, string> = { ...((options.env ?? process.env) as Record<string, string>) };
  if (quiet) env.LOBBY_E2E_QUIET = "1";
  else delete env.LOBBY_E2E_QUIET;
  let home: string | undefined;
  if (env.HOME === undefined || env.HOME === process.env.HOME) env.HOME = home = fs.mkdtempSync(path.join(os.tmpdir(), "lobby-e2e-home-"));
  const args = env.LOBBY_E2E_LOCAL_NAMES === "1" ? [localNames(), ...(options.args ?? [])] : options.args;
  const app = await _electron.launch({ ...options, args, env }).catch((e: unknown) => {
    if (home !== undefined) fs.rmSync(home, { recursive: true, force: true });
    throw e;
  });
  if (home !== undefined) app.on("close", () => fs.rmSync(home!, { recursive: true, force: true }));
  return app;
}

// Runs code in a microapp's frame the way a page's own timer would: with no click behind it. Playwright's evaluate,
// and any locator check inside the frame, counts as one for 5 seconds, so a test of the click gate never touches the
// frame through Playwright: it waits for it with loadedWithoutClick. Undefined while the frame is not there.
export async function withoutClick(app: ElectronApplication, id: string, code: string): Promise<unknown> {
  return app.evaluate(({ BrowserWindow }, [id, code]) => {
    const frame = BrowserWindow.getAllWindows()[0]?.webContents.mainFrame.framesInSubtree.find((f) => f.url.startsWith(`lobby-app://m-${id}/`));
    return frame?.executeJavaScript(code, false);
  }, [id, code] as const);
}

// Resolves once the microapp's frame has loaded and holds no click.
export const loadedWithoutClick = (app: ElectronApplication, id: string) =>
  expect.poll(() => withoutClick(app, id, `document.readyState === "complete" && typeof window.lobby === "object" && !navigator.userActivation.isActive`),
    { timeout: 15_000 }).toBe(true);
