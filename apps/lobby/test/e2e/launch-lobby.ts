import { _electron, type ElectronApplication } from "@playwright/test";

type LaunchOptions = NonNullable<Parameters<typeof _electron.launch>[0]>;

// Every end-to-end launch of Lobby goes through here, in the test-only quiet mode: its windows open without taking
// the front from the person at the machine. A test that truly needs real focus passes `{ quiet: false }`, with a
// comment saying why; its app then has no LOBBY_E2E_QUIET at all, whatever this process exported.
export async function launchLobby(options: LaunchOptions, { quiet = true }: { quiet?: boolean } = {}): Promise<ElectronApplication> {
  const env: Record<string, string> = { ...((options.env ?? process.env) as Record<string, string>) };
  if (quiet) env.LOBBY_E2E_QUIET = "1";
  else delete env.LOBBY_E2E_QUIET;
  return _electron.launch({ ...options, env });
}
