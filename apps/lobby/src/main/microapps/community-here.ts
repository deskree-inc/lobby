// What the Community page may know of this computer (ADR 0098): Lobby's version, and whether an agent, git and GitHub's
// gh are there. They are looked for where Lobby already looks when it needs them, and none is started. Nothing else is
// said: not where they are, their versions, who is signed in, or any project.
import type { Here } from "../../shared/community-page";

const LOOK_AGAIN_MS = 5_000;

export interface AgentsHere { chosen: boolean; any: boolean }

// Whether a task could be started on the agent chosen for them, and whether any agent is there at all. The first looks
// for the program a task would start; the second counts a desktop app or an editor too, whose sessions Lobby follows.
// The others are looked for only when the chosen one isn't there.
export async function agentsHere<Id extends string>(chosen: Id, all: readonly Id[],
  look: { starts(id: Id): Promise<boolean>; installed(id: Id): Promise<boolean> }): Promise<AgentsHere> {
  if (await look.starts(chosen).catch(() => false)) return { chosen: true, any: true };
  const there = await Promise.all(all.map((id) => look.installed(id).catch(() => false)));
  return { chosen: false, any: there.some(Boolean) };
}

// What is found stays found, as Lobby's own gh does, so coming back to the window starts no login shell for it; what
// isn't is looked for again after a few seconds, or at once when another agent is chosen.
export function createHere(deps: {
  version: string; chosen(): string; agent(): Promise<AgentsHere>; git(): Promise<boolean>; gh(): Promise<boolean>; now(): number;
}): () => Promise<Here> {
  let last: { at: number; chosen: string; here: Promise<Here> } | undefined;
  const found = new Set<string>();
  const once = async (key: string, look: () => Promise<boolean>): Promise<boolean> => {
    if (!found.has(key) && await look().catch(() => false)) found.add(key);
    return found.has(key);
  };
  const look = async (chosen: string): Promise<Here> => {
    let any = false;
    const [agent, git, gh] = await Promise.all([
      once(`agent:${chosen}`, async () => {
        const a = await deps.agent();
        any = a.any;
        return a.chosen;
      }),
      once("git", deps.git), once("gh", deps.gh),
    ]);
    return { lobby: deps.version, agent, anyAgent: agent || any, git, gh };
  };
  return () => {
    const chosen = deps.chosen();
    if (last === undefined || last.chosen !== chosen || deps.now() - last.at >= LOOK_AGAIN_MS) last = { at: deps.now(), chosen, here: look(chosen) };
    return last.here;
  };
}

// macOS has a stand-in at /usr/bin/git whether or not git is installed, which opens Apple's installer when run. There,
// git counts as installed only with the developer tools the stand-in hands over to.
const APPLE_GIT = ["/Library/Developer/CommandLineTools/usr/bin/git", "/var/db/xcode_select_link/usr/bin/git",
  "/Applications/Xcode.app/Contents/Developer/usr/bin/git"];
export async function gitHere(platform: NodeJS.Platform, find: () => Promise<string | null>, exists: (path: string) => Promise<boolean>): Promise<boolean> {
  const found = await find();
  if (found === null) return false;
  if (platform !== "darwin" || found !== "/usr/bin/git") return true;
  return (await Promise.all(APPLE_GIT.map(exists))).some(Boolean);
}
