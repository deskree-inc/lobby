import type { InstalledMicroapps } from "./microapps/installed";

// The end-to-end tests' way to install and remove a microapp, from the main process only: no channel, no preload
// and no page reaches it. A packaged app never has it, whatever its environment holds.
export function testInstall(isPackaged: boolean, env: NodeJS.ProcessEnv, installed: InstalledMicroapps):
  { install(dir: string): Promise<void>; uninstall(id: string): Promise<void> } | undefined {
  if (isPackaged || env.LOBBY_E2E_INSTALL !== "1") return undefined;
  return {
    install: (dir) => installed.install(dir, { kind: "folder", path: dir }),
    uninstall: (id) => installed.uninstall(id),
  };
}
