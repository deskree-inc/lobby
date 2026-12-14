import type { Sessions } from "./sessions/service";

// The end-to-end tests' way to read the invitation of a session a microapp hosts, so they can look for its key where it
// must never be, and the words a microapp's session ended with, which no page is told. From the main process only: no
// channel, no preload and no page reaches it. The other main-process readers of Sessions.invitation are copyInvitation in
// settings/sessions.ts and lobby:shared-copy-invitation in host/library.ts, which write the clipboard and return nothing
// to the page. A packaged app never has this one, whatever its environment holds.
export function testSessions(isPackaged: boolean, env: NodeJS.ProcessEnv, sessions: Pick<Sessions, "of" | "invitation" | "onPage">):
  { invitation(id: string): string | undefined; watch(id: string): void; ended(id: string): string | undefined } | undefined {
  if (isPackaged || env.LOBBY_E2E_SESSIONS !== "1") return undefined;
  const watched = new Set<string>();
  const endings = new Map<string, string>();
  return {
    invitation(id) {
      const now = sessions.of(id);
      return now === undefined ? undefined : sessions.invitation(now.session);
    },
    watch(id) {
      if (watched.has(id)) return;
      watched.add(id);
      sessions.onPage(id, (e) => {
        if (e.t === "ended") endings.set(id, e.reason);
      });
    },
    ended(id) {
      return endings.get(id);
    },
  };
}
