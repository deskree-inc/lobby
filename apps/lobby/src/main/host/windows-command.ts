// git and gh in a microapp's command, on Windows (ADR 0109). Microapps name them as macOS and Linux have them,
// "/usr/bin/git" and "/usr/bin/env gh", and Windows has neither path. Lobby puts the installed program's own full path
// in their place before it asks the person, so the program that is shown, remembered and run is one and the same. Only
// these two, by a list: other names mean something else there (Windows has a find and a sort of its own).
import { findGh, findGit } from "../microapps/find-git";

type Name = "git" | "gh";
export type Found = { argv: string[] } | { missing: string };

// Said to the microapp, and by it to the person, when the program isn't there. Lobby's own words, never the microapp's.
const MISSING: Record<Name, string> = {
  git: "Git is not installed on this computer, or Lobby could not find it.",
  gh: "GitHub's gh is not installed on this computer, or Lobby could not find it.",
};

// Which of the two a command runs, and the arguments it gives it; undefined for any other command.
function named(argv: string[]): { name: Name; args: string[] } | undefined {
  const [program, first] = argv;
  if (program === "/usr/bin/git" || program === "git") return { name: "git", args: argv.slice(1) };
  if (program === "gh") return { name: "gh", args: argv.slice(1) };
  if (program === "/usr/bin/env" && (first === "git" || first === "gh")) return { name: first, args: argv.slice(2) };
  return undefined;
}

export async function windowsCommand(argv: string[], env: NodeJS.ProcessEnv,
  find: Record<Name, (env: NodeJS.ProcessEnv) => Promise<string | null>> = { git: (e) => findGit(e, "win32"), gh: (e) => findGh(e, "win32") }): Promise<Found> {
  const command = named(argv);
  if (command === undefined) return { argv };
  const program = await find[command.name](env);
  return program === null ? { missing: MISSING[command.name] } : { argv: [program, ...command.args] };
}
