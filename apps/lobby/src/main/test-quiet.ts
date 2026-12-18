// The end-to-end tests' quiet mode: Lobby runs as an accessory app and shows its windows without taking focus, so
// a test run never takes the front from the person at the machine. A packaged app never has it, whatever its
// environment holds. It is decided and applied at module load in index.ts, before the early exits (check mode's
// refusal, a second start handing over its link) and before `ready`, so even a start that exits at once is quiet.
export function testQuiet(isPackaged: boolean, env: NodeJS.ProcessEnv): boolean {
  return !isPackaged && env.LOBBY_E2E_QUIET === "1";
}

// In quiet mode the app is an accessory from its first line on: no Dock icon, and it never becomes the active app on
// its own. Any other app keeps the regular policy.
export function keepInBackground(quiet: boolean, app: Pick<Electron.App, "setActivationPolicy">): void {
  if (!quiet) return;
  app.setActivationPolicy?.("accessory");
}

// In quiet mode an uncaught error in the main process is written to stderr and ends the app with code 1, so the test
// fails in its log rather than Electron's modal error dialog appearing on the person's screen. Any other app keeps
// Electron's own handling.
export function quietCrashes(quiet: boolean, proc: Pick<NodeJS.Process, "on" | "exit"> = process,
  write: (text: string) => void = (text) => process.stderr.write(text)): void {
  if (!quiet) return;
  proc.on("uncaughtException", (error: Error) => {
    write(`Lobby: an uncaught error in the main process: ${error?.stack ?? String(error)}\n`);
    proc.exit(1);
  });
}
