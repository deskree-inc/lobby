// What the Community page may know of this computer (ADR 0098): Lobby's version, and whether an agent, git and GitHub's
// gh are there. They are looked for where Lobby already looks when it needs them, and none is started. Nothing else is
// said: not where they are, their versions, who is signed in, or any project.
import type { Here } from "../../shared/community-page";

const LOOK_AGAIN_MS = 5_000;

export function createHere(deps: {
  version: string; agent(): Promise<boolean>; git(): Promise<boolean>; gh(): Promise<boolean>; now(): number;
}): () => Promise<Here> {
  let last: { at: number; here: Promise<Here> } | undefined;
  const look = async (): Promise<Here> => {
    const [agent, git, gh] = await Promise.all([deps.agent, deps.git, deps.gh].map((f) => f().catch(() => false)));
    return { lobby: deps.version, agent: agent!, git: git!, gh: gh! };
  };
  return () => {
    if (last === undefined || deps.now() - last.at >= LOOK_AGAIN_MS) last = { at: deps.now(), here: look() };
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
