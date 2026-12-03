// The end-to-end tests' quiet mode: Lobby runs as an accessory app and shows its windows without taking focus, so
// a test run never takes the front from the person at the machine. A packaged app never has it, whatever its
// environment holds.
export function testQuiet(isPackaged: boolean, env: NodeJS.ProcessEnv): boolean {
  return !isPackaged && env.LOBBY_E2E_QUIET === "1";
}
