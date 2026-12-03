import type { Sessions } from "./sessions/service";

// The end-to-end tests' way to read the invitation of a session a microapp hosts, so they can look for its key where it
// must never be. From the main process only: no channel, no preload and no page reaches it. This file is the only
// reader of Sessions.invitation in the main process. A packaged app never has it, whatever its environment holds.
export function testSessions(isPackaged: boolean, env: NodeJS.ProcessEnv, sessions: Pick<Sessions, "of" | "invitation">):
  { invitation(id: string): string | undefined } | undefined {
  if (isPackaged || env.LOBBY_E2E_SESSIONS !== "1") return undefined;
  return {
    invitation(id) {
      const now = sessions.of(id);
      return now === undefined ? undefined : sessions.invitation(now.session);
    },
  };
}
