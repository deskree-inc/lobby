import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron, type ElectronApplication } from "@playwright/test";

type LaunchOptions = NonNullable<Parameters<typeof _electron.launch>[0]>;

// Every end-to-end launch of Lobby goes through here, in the test-only quiet mode: its windows open without taking
// the front from the person at the machine. A test that truly needs real focus passes `{ quiet: false }`, with a
// comment saying why; its app then has no LOBBY_E2E_QUIET at all, whatever this process exported.
// Each launch also gets a new temp home folder, removed once the app has exited, so nothing Lobby reads or writes
// under the home folder (the lobby command in ~/.local/bin, the shell's profile) is the real one. A test that passes a
// HOME of its own keeps it.
export async function launchLobby(options: LaunchOptions, { quiet = true }: { quiet?: boolean } = {}): Promise<ElectronApplication> {
  const env: Record<string, string> = { ...((options.env ?? process.env) as Record<string, string>) };
  if (quiet) env.LOBBY_E2E_QUIET = "1";
  else delete env.LOBBY_E2E_QUIET;
  let home: string | undefined;
  if (env.HOME === undefined || env.HOME === process.env.HOME) env.HOME = home = fs.mkdtempSync(path.join(os.tmpdir(), "lobby-e2e-home-"));
  const app = await _electron.launch({ ...options, env }).catch((e: unknown) => {
    if (home !== undefined) fs.rmSync(home, { recursive: true, force: true });
    throw e;
  });
  if (home !== undefined) app.on("close", () => fs.rmSync(home!, { recursive: true, force: true }));
  return app;
}
