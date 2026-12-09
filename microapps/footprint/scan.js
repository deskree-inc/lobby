// Measuring. The page sends scan.sh, word for word, to /bin/sh through Lobby's direct commands, so it runs only after
// the person says yes in the Run dialog. The script finds the projects the way Lobby does: the folder each Claude Code
// and Codex session ran in, taken up to its git repository's main folder, leaving out the home folder, ~/Library and
// any folder that holds another project. Its output is one fact per line:
//   <session file>:"cwd":"<folder>"   a session's working folder; the file's path says which agent
//   P  a project: path, KB on disk, KB of dependencies, KB of build output, last change (epoch), git worktree count
//      (0 without git), commits on no remote
//   K  a shared cache: KB, path under the home folder

// Finishes the Run dialog's sentence: "Footprint wants to run a command to measure disk space used by your projects."
const PURPOSE = "measure disk space used by your projects";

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
  { name: "pip cache", path: "~/Library/Caches/pip", clear: "pip cache purge" },
  { name: "Homebrew cache", path: "~/Library/Caches/Homebrew", clear: "brew cleanup" },
];

const mb = (kb) => Math.round(Number(kb) / 1024);
const DAY = 86400;
const SESSION = /^\.(claude|codex)\/[^:]*:"cwd":"(.*)"$/;

// The numbers in a measurement, or undefined when the output holds no project at all.
export function parse(out, now = Date.now()) {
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
    if (tag === "P" && f.length >= 6) found.push(f);
    else if (tag === "K" && f.length === 2) kb.set(f[1], Number(f[0]));
  }
  if (found.length === 0) return undefined;

  // macOS keeps every home folder at /Users/<name>; a path there reads from "~".
  const home = /^\/Users\/[^/]+/.exec(found[0][0])?.[0];
  const tilde = (path) => (home !== undefined && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path);

  const projects = found.map(([path, total, deps, build, changed, worktrees, unpushed]) => {
    const commits = Number(unpushed);
    const git = Number(worktrees) > 0;
    return {
      name: path.split("/").pop(), path: tilde(path), total: mb(total), deps: mb(deps), build: mb(build),
      days: Math.max(0, Math.floor((now / 1000 - Number(changed)) / DAY)), sessions: 0, codex: 0,
      backup: !git ? "no git" : commits > 0 ? `${commits} unpushed ${commits === 1 ? "commit" : "commits"}` : "",
      worktrees: git ? Number(worktrees) - 1 : 0,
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
// { ok: false, off } where off is true when the commands switch is off.
export async function measure() {
  const run = window.lobby?.commands?.run;
  if (typeof run !== "function") return { ok: false, off: true };
  const script = (await fetch("scan.sh").then((r) => r.text())).trim();
  const result = await run(["/bin/sh", "-c", script], { timeoutMs: 5 * 60 * 1000, purpose: PURPOSE });
  if (!result.ok) return { ok: false, off: /switched off/.test(result.reason) };
  const data = parse(result.stdout);
  return data ? { ok: true, data } : { ok: false, off: false };
}
