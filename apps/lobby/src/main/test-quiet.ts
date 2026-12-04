// The end-to-end tests' quiet mode: Lobby runs as an accessory app and shows its windows without taking focus, so
// a test run never takes the front from the person at the machine. A packaged app never has it, whatever its
// environment holds.
export function testQuiet(isPackaged: boolean, env: NodeJS.ProcessEnv): boolean {
  return !isPackaged && env.LOBBY_E2E_QUIET === "1";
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
