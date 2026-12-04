import type { HostPages } from "./host/host-page";
import type { SessionId } from "./sessions/wire";

// The end-to-end tests' way to start and stop a host page before any session service is wired in, from the main
// process only: no channel, no preload and no page reaches it. A packaged app never has it, whatever its environment
// holds.
export function testHost(isPackaged: boolean, env: NodeJS.ProcessEnv, pages: Pick<HostPages, "start" | "stop">):
  { start(id: string, session: SessionId): Promise<{ ok: true } | { ok: false; reason: string }>; stop(session: SessionId): void } | undefined {
  if (isPackaged || env.LOBBY_E2E_HOST !== "1") return undefined;
  return {
    start: (id, session) => pages.start(id, session),
    stop: (session) => pages.stop(session),
  };
}
