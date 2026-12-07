// Runs Lobby on the sample microapps, so Home has something on it: `pnpm --filter lobby samples`.
// The profile lives in apps/lobby/.samples-profile (ignored by git) and keeps what you change between runs.
// `--fresh` throws it away and starts again from samples/board.json and samples/grants.json.
// The samples themselves are kept on your own machine, never in git: apps/lobby/samples holds board.json, grants.json
// and a microapps folder of your own.
// Connect writes to a stand-in settings file inside that profile, never to Claude Code's own.
// Lobby's own shipped microapps are there too: each run copies them, then the samples over them (a sample in a
// folder of the same name wins), into one folder inside the profile, since Lobby reads its microapps from one folder.
import { spawn } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const samples = join(app, "samples");
const profile = join(app, ".samples-profile");
const shipped = join(app, "../../microapps");
const inUse = join(profile, "microapps-in-use");

if (!existsSync(join(samples, "board.json")) || !existsSync(join(samples, "microapps"))) {
  console.error(`No samples in ${samples}: put board.json, grants.json and a microapps folder there (ignored by git).`);
  process.exit(1);
}
if (process.argv.includes("--fresh")) rmSync(profile, { recursive: true, force: true });
if (!existsSync(join(profile, "board.json"))) {
  mkdirSync(profile, { recursive: true });
  for (const file of ["board.json", "grants.json"]) copyFileSync(join(samples, file), join(profile, file));
}

rmSync(inUse, { recursive: true, force: true });
mkdirSync(inUse, { recursive: true });
for (const from of [shipped, join(samples, "microapps")]) {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    rmSync(join(inUse, entry.name), { recursive: true, force: true });
    cpSync(join(from, entry.name), join(inUse, entry.name), { recursive: true });
  }
}

const child = spawn("pnpm", ["run", "dev"], {
  cwd: app,
  stdio: "inherit",
  env: {
    ...process.env,
    LOBBY_USER_DATA: profile,
    LOBBY_MICROAPPS_DIR: inUse,
    LOBBY_CLAUDE_SETTINGS: join(profile, "claude-settings.json"),
  },
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 0));
