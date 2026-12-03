import type { Sessions } from "./sessions/service";

// The end-to-end tests' way to read the invitation of a session a microapp hosts, so they can look for its key where it
// must never be. From the main process only: no channel, no preload and no page reaches it. The other main-process
// reader of Sessions.invitation is copyInvitation in settings/sessions.ts, which writes the clipboard and returns
// nothing to the page. A packaged app never has this one, whatever its environment holds.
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
