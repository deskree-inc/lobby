// Measuring. The page sends scan.sh, word for word, to /bin/sh through Lobby's direct commands, so it runs only after
// the person says yes in the Run dialog. The script finds the projects the way Lobby does: the folder each Claude Code
// and Codex session ran in, taken up to its git repository's main folder, keeping only folders inside the home folder
// (not the home folder itself) and leaving out any folder that holds another project; parse leaves out ~/Library, as
// Lobby's list does. Lobby takes the script as one argument
// of at most 1000 characters, inside the Run dialog's bound: Lobby's footprint-scan.test.ts checks both.
// Its output is one fact per line:
//   <session file>:"cwd":"<folder>"   a session's working folder; the file's path says which agent
//   P  a project: path, KB on disk, KB of dependencies, KB of build output, last change (epoch), commits on no
//      remote (empty without git)
//   a shared cache, as du gives it: KB, path under the home folder

// Shown after "It says:" in the Run dialog: "Footprint wants to run a command." then "It says: to measure disk space used by your projects."
const PURPOSE = "to measure disk space used by your projects";

// Shared caches outside any project folder. clear is the tool's own command to empty it, or null when there is none;
// agent marks the folders one agent keeps for itself.
const CACHES = [
  { name: "Docker", path: "~/Library/Containers/com.docker.docker", clear: null },
  { name: "iOS simulators", path: "~/Library/Developer/CoreSimulator", clear: "xcrun simctl delete unavailable" },
  { name: "Claude VM bundles", path: "~/Library/Application Support/Claude/vm_bundles", clear: null, agent: "claude" },
  { name: "npm cache", path: "~/.npm", clear: "npm cache clean --force" },
  { name: "Claude Code sessions", path: "~/.claude/projects", clear: null, agent: "claude" },
  { name: "Xcode DerivedData", path: "~/Library/Developer/Xcode/DerivedData", clear: "rm -rf ~/Library/Developer/Xcode/DerivedData" },
  { name: "pnpm store", path: "~/Library/pnpm", clear: "pnpm store prune" },
  { name: "~/.cache", path: "~/.cache", clear: null },
  { name: "Playwright browsers", path: "~/Library/Caches/ms-playwright", clear: null },
  { name: "Claude app data", path: "~/Library/Application Support/Claude", clear: null, agent: "claude" },
  { name: "Rust toolchains", path: "~/.rustup", clear: null },
  { name: "CocoaPods cache", path: "~/Library/Caches/CocoaPods", clear: "pod cache clean --all" },
  { name: "pnpm cache", path: "~/Library/Caches/pnpm", clear: null },
  { name: "Codex data", path: "~/.codex", clear: null, agent: "codex" },
  { name: "Codex app data", path: "~/Library/Application Support/Codex", clear: null, agent: "codex" },
  { name: "Homebrew cache", path: "~/Library/Caches/Homebrew", clear: "brew cleanup" },
  { name: "Electron downloads", path: "~/Library/Caches/electron", clear: null },
  { name: "pip cache", path: "~/Library/Caches/pip", clear: "pip cache purge" },
];

const mb = (kb) => Math.round(Number(kb) / 1024);
const DAY = 86400;
const SESSION = /^\.(claude|codex)\/[^:]*:"cwd":"(.*)"$/;

// The numbers in a measurement, or undefined when the output holds no project at all. worktrees maps a project's
// main folder to its worktree count, from Lobby's project list.
// err is what the run wrote to stderr: a folder macOS would not let it read is named there, and a project holding one
// has noAccess, its size not known.
export function parse(out, worktrees = new Map(), now = Date.now(), err = "") {
  const found = [];
  const cwds = { claude: [], codex: [] };
  const kb = new Map();
  for (const line of out.split("\n")) {
    const session = SESSION.exec(line);
    if (session) {
      try { cwds[session[1]].push(JSON.parse(`"${session[2]}"`)); } catch { /* not a folder */ }
      continue;
    }
    const [tag, ...f] = line.split("\t");
    // (the script ends each project's folder with a slash, so app and app-2 sort apart)
    if (tag === "P" && f.length === 6 && !/^\/Users\/[^/]+\/Library\//.test(f[0])) found.push([f[0].replace(/(.)\/+$/, "$1"), ...f.slice(1)]);
    else if (/^\d+$/.test(tag) && f.length === 1) kb.set(f[0], Number(tag));
  }
  if (found.length === 0) return undefined;

  // macOS keeps every home folder at /Users/<name>; a path there reads from "~".
  const home = /^\/Users\/[^/]+/.exec(found[0][0])?.[0];
  const tilde = (path) => (home !== undefined && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path);

  const denied = [...err.matchAll(/^\w+: (.+): Operation not permitted$/gm)].map((m) => m[1]);
  const projects = found.map(([path, total, deps, build, changed, unpushed]) => {
    const commits = Number(unpushed);
    const git = unpushed !== "";
    const noAccess = denied.some((d) => d === path || d.startsWith(`${path}/`));
    return {
      ...(noAccess ? { noAccess } : {}),
      name: path.split("/").pop(), path: tilde(path), total: mb(total), deps: mb(deps), build: mb(build),
      days: Math.max(0, Math.floor((now / 1000 - Number(changed)) / DAY)), sessions: 0, codex: 0,
      backup: !git ? "no git" : commits > 0 ? `${commits} unpushed ${commits === 1 ? "commit" : "commits"}` : "",
      worktrees: worktrees.get(path) ?? 0,
    };
  });

  // A session counts toward the project it ran in, or in any folder under it (a worktree, an app's workspace).
  for (const [agent, list] of Object.entries(cwds)) {
    for (const cwd of list) {
      const owner = projects.find((p) => tilde(cwd) === p.path || tilde(cwd).startsWith(`${p.path}/`));
      if (owner) owner[agent === "claude" ? "sessions" : "codex"] += 1;
    }
  }

  const caches = CACHES.map((c) => {
    const rel = c.path.slice(2);
    if (!kb.has(rel)) return undefined;
    // The VM bundles are a tile of their own, so Claude's app data leaves them out.
    const total = c.name === "Claude app data" && kb.has(`${rel}/vm_bundles`) ? kb.get(rel) - kb.get(`${rel}/vm_bundles`) : kb.get(rel);
    return { ...c, total: mb(total) };
  }).filter((c) => c !== undefined).sort((a, b) => b.total - a.total);

  const sum = (list, key) => Math.round(list.reduce((s, x) => s + x[key], 0));
  const totals = { projects: projects.length, total: sum(projects, "total"), deps: sum(projects, "deps"), caches: sum(caches, "total") };
  return { projects, caches, totals, at: now };
}

// Runs scan.sh once, after the person says yes in Lobby's Run dialog. Resolves to { ok: true, data } or
// { ok: false, off, declined, reason }: off when the commands switch is off, declined when the person said Don't run.
export async function measure() {
  const run = window.lobby?.commands?.run;
  if (typeof run !== "function") return { ok: false, off: true, declined: false, reason: "" };
  const script = (await fetch("scan.sh").then((r) => r.text())).trim();
  const result = await run(["/bin/sh", "-c", script], { timeoutMs: 5 * 60 * 1000, purpose: PURPOSE });
  if (!result.ok) return { ok: false, off: /switched off/.test(result.reason), declined: /chose not to run/.test(result.reason), reason: result.reason };
  // Output past Lobby's 1 MiB is cut, and the projects come last: a cut run measured nothing it can show.
  if (result.truncated) return { ok: false, off: false, declined: false, reason: "There are too many sessions to measure in one run." };
  // Each project's worktrees, from Lobby's list: the script has no room left to count them.
  const list = await window.lobby?.sessions?.projects?.().catch(() => []) ?? [];
  const worktrees = new Map(list.map((p) => [p.places.find((pl) => !pl.worktree)?.folder ?? p.id, p.places.filter((pl) => pl.worktree).length]));
  const data = parse(result.stdout, worktrees, Date.now(), result.stderr);
  return data ? { ok: true, data } : { ok: false, off: false, declined: false, reason: "The measuring found no projects." };
}

// One measuring at a time, page or widget: the one running marks it in state, so the other shows it measuring and
// waits for it instead of asking again. The mark is renewed every 30 seconds while the run lasts (the Run dialog
// included) and taken off when the frame goes, so one not renewed for 90 seconds is a run that never finished.
const BUSY = "measuring";
const STALE_MS = 90 * 1000;
const RENEW_MS = 30 * 1000;
const state = () => window.lobby?.state;

export async function measuring() {
  const at = await state()?.get(BUSY).catch(() => undefined);
  return typeof at === "number" && Date.now() - at < STALE_MS;
}

// Whether the last run got past the commands switch (it ran, or the person chose not to run it). Lobby tells a
// microapp no switch's state, so until a run says so the widget asks for Allow, as the page does.
export async function commandsOn() {
  return (await state()?.get(ON).catch(() => undefined)) === true;
}
const ON = "commands-on";

// Measures, keeps the result as "measured" (and whether the switch let it run), and clears the mark however it ends. A second
// call while one runs in this frame (a double click) gets the first one's answer.
let running = null;
export function measureAndKeep() {
  running ??= keepOne().finally(() => { running = null; });
  return running;
}
const unmark = () => { void state()?.remove(BUSY).catch(() => undefined); };
async function keepOne() {
  const mark = () => state()?.set(BUSY, Date.now()).catch(() => undefined);
  await mark();
  const renew = setInterval(mark, RENEW_MS);
  window.addEventListener("pagehide", unmark);
  try {
    const result = await measure();
    if (result.ok) await state()?.set("measured", result.data).catch(() => undefined);
    if (result.off) await state()?.remove(ON).catch(() => undefined);
    else await state()?.set(ON, true).catch(() => undefined);
    return result;
  } finally {
    clearInterval(renew);
    window.removeEventListener("pagehide", unmark);
    await state()?.remove(BUSY).catch(() => undefined);
  }
}

// Resolves once no measuring is under way, checking every 2 seconds.
export async function settled() {
  while (await measuring()) await new Promise((r) => setTimeout(r, 2000));
}

