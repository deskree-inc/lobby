// Throwaway diagnostic: the Community clone's exact git run, and variants, printing git's stderr.
import { execFile } from "node:child_process";
import { lookup } from "node:dns/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const addr = (await lookup("github.com", { all: true }))[0].address;
const base = { attr: [`--attr-source=${EMPTY_TREE}`], hooks: ["-c", "core.hooksPath=/dev/null"], links: ["-c", "core.symlinks=false"],
  cred: ["-c", "credential.interactive=false"], redir: ["-c", "http.followRedirects=false"], pin: ["-c", `http.curloptResolve=github.com:443:${addr}`] };
const ENV = { GIT_ALLOW_PROTOCOL: "https", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
function run(label, drop = [], dropEnv = []) {
  return new Promise((res) => {
    const root = mkdtempSync(join(tmpdir(), "diag-")); const home = mkdtempSync(join(root, "home-"));
    const args = Object.entries(base).filter(([k]) => !drop.includes(k)).flatMap(([, v]) => v);
    const env = { ...process.env, ...ENV, HOME: home, XDG_CONFIG_HOME: home };
    for (const k of dropEnv) delete env[k];
    execFile("git", [...args, "clone", "--depth", "1", "--no-tags", "--", "https://github.com/deskree-inc/lobby-microapps", join(root, "catalog-x")], { env, timeout: 120000 }, (e, so, se) => {
      console.log(`== ${label}: ${e ? "FAIL " + (e.code ?? "") : "ok"}\n${se}`); rmSync(root, { recursive: true, force: true }); res();
    });
  });
}
execFile("git", ["--version"], (e, so) => console.log("git:", so, e?.message ?? ""));
await run("as Lobby");
for (const k of Object.keys(base)) await run(`without ${k}`, [k]);
for (const k of Object.keys(ENV)) await run(`without env ${k}`, [], [k]);
