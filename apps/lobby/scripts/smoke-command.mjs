// Tries the lobby command of a packaged Lobby as a person gets it (ADR 0099): Install in Settings › General › Terminal,
// then the command from the terminals of this machine, with no Node on the PATH, then Remove. Used by
// scripts/smoke-packaged.mjs on Windows and Linux and test/e2e/packaged-launch.ts on macOS, each with a home folder of
// its own, and by scripts/smoke-installer.mjs, whose Lobby is installed, updated and removed.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PROBE = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures", "microapps", "tool-probe");
const windows = process.platform === "win32";

function fail(message) {
  throw new Error(`smoke-command: ${message}`);
}

async function until(what, test, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const got = await test();
    if (got) return got;
    await new Promise((r) => setTimeout(r, 200));
  }
  return fail(`timed out waiting until ${what}`);
}

// How each terminal of this machine runs a typed line. Only the system's own folders and the command's are on the PATH,
// so a Node that the machine has is not found.
function terminals(bin) {
  if (!windows) {
    const env = { PATH: `${bin}:/usr/bin:/bin` };
    return [{ name: "sh", env, run: (line) => ["/bin/sh", ["-c", line]] }];
  }
  const root = process.env.SystemRoot;
  const system = `${root}\\System32;${root};${root}\\System32\\WindowsPowerShell\\v1.0`;
  const env = { PATH: `${system};${bin}` };
  const bash = "C:\\Program Files\\Git\\bin\\bash.exe";
  return [
    { name: "Command Prompt", env, run: (line) => ["cmd.exe", ["/d", "/s", "/c", `"${line}"`]], verbatim: true },
    { name: "PowerShell", env, run: (line) => ["powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `${line}; exit $LASTEXITCODE`]] },
    ...(existsSync(bash) ? [{ name: "Git Bash", env, run: (line) => [bash, ["-c", line]] }] : fail("Git Bash is missing")),
  ];
}

// Types one line in one terminal, in `cwd`, and gives back the exit code and what was printed.
function type(terminal, line, cwd, extra = {}) {
  const [file, args] = terminal.run(line);
  // (PATH may be spelled Path on Windows, and only one of the two may be handed on)
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"));
  const r = spawnSync(file, args, { cwd, env: { ...base, ...terminal.env, ...extra }, encoding: "utf8", timeout: 90_000, windowsVerbatimArguments: terminal.verbatim === true });
  return { code: r.status, out: (r.stdout ?? "").replaceAll("\r", ""), err: `${r.stderr ?? ""}${r.error ?? ""}`.replaceAll("\r", "") };
}

// create, check, check --tools, artifact and a wrong use, in each terminal. `tools` is false where the machine cannot
// show a page.
export function tryCommand(home, { extra = {}, tools = true } = {}) {
  for (const terminal of terminals(join(home, ".local", "bin"))) {
    const work = mkdtempSync(join(tmpdir(), "lobby smoke "));
    try {
      const expect = (line, code, out) => {
        const got = type(terminal, line, work, extra);
        if (got.code !== code || !out.test(got.out + got.err)) fail(`${terminal.name}: ${line}\nexit ${got.code}, not ${code}\n${got.out}\n${got.err}`);
        return got.out;
      };
      expect('lobby create "my notes" --id my-notes --name "My notes & more"', 0, /^Made my notes\./);
      const made = JSON.parse(readFileSync(join(work, "my notes", "lobby.json"), "utf8"));
      if (made.name !== "My notes & more") fail(`${terminal.name}: the name became ${made.name}`);
      expect('lobby check "my notes"', 0, /^ok$/m);
      const report = JSON.parse(expect('lobby check "my notes" --json', 0, /^\{/));
      if (report.ok !== true) fail(`${terminal.name}: --json says ${JSON.stringify(report)}`);
      expect("lobby check nowhere", 1, /^not ok$/m);
      expect("lobby chek", 2, /^Usage:/m);
      if (tools) {
        // The template's one tool is registered; tool-probe registers a second one that its manifest does not list.
        expect('lobby check "my notes" --tools', 0, /^ok$/m);
        cpSync(PROBE, join(work, "probe"), { recursive: true });
        expect("lobby check probe --tools", 0, /tool-not-listed/);
      }
      console.log(`smoke-command: ${terminal.name} ran lobby create and check${tools ? ", with --tools" : ""}`);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
}

const inSettings = (app, code) => app.evaluate(async ({ webContents }, js) => {
  const contents = webContents.getAllWebContents().find((c) => c.getURL().startsWith("lobby-app://settings/"));
  return contents === undefined ? undefined : contents.executeJavaScript(js);
}, code);
const row = (app) => inSettings(app, `(() => {
  const b = document.querySelector('[data-key="lobby-command"]');
  return b === null || b.disabled ? null : { button: b.textContent, detail: b.closest(".x-set").querySelector(".grow > .d").textContent,
    code: b.closest(".x-set").querySelector("pre.c-code")?.textContent ?? null };
})()`);
const press = (app) => inSettings(app, `document.querySelector('[data-key="lobby-command"]').click(); true`);

// The files the command is, in the .local/bin of a home folder.
export const commandFiles = (home) => (windows ? ["lobby.cmd", "lobby"] : ["lobby"]).map((name) => join(home, ".local", "bin", name));

// Opens Settings in a running packaged Lobby whose home folder is `home` and presses Install. It gives back the row as
// it then is.
export async function pressInstall(app, page, home) {
  await page.evaluate(() => window.lobbyBoard.openSettings());
  await until("Settings shows an Install button", async () => (await row(app))?.button === "Install");
  await press(app);
  const installed = await until("Settings says the command is installed", async () => {
    const r = await row(app);
    return r?.button === "Remove" ? r : undefined;
  });
  for (const file of commandFiles(home)) if (!existsSync(file)) fail(`${file} was not written`);
  console.log(`smoke-command: installed, and Settings shows ${installed.detail}`);
  return installed;
}

// pressInstall, the command in every terminal, then Remove.
export async function smokeCommand(app, page, home, options = {}) {
  const installed = await pressInstall(app, page, home);
  tryCommand(home, options);
  await press(app);
  await until("Settings offers Install again", async () => (await row(app))?.button === "Install");
  for (const file of commandFiles(home)) if (existsSync(file)) fail(`${file} is still there after Remove`);
  console.log("smoke-command: Remove took it away");
  return installed;
}
