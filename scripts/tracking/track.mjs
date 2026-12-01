#!/usr/bin/env node
// Keeps GitHub milestones and issues in step with the plan.
//
//   node scripts/tracking/track.mjs sync           print what would change, change nothing
//   node scripts/tracking/track.mjs sync --write   create and update labels, milestones, issues
//   node scripts/tracking/track.mjs check          compare GitHub with the plan and the manifest
//                                                  (--ref <branch> reads headings from that branch, not main)
//   node scripts/tracking/track.mjs status         progress per milestone and what is ready
//
// The plan file owns the steps. items.json owns milestone, labels, blockers and
// "done when". GitHub owns open or closed. This script never opens or closes an issue.
// It needs the `gh` program, signed in, run from inside the repository.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const manifest = JSON.parse(readFileSync(join(here, "items.json"), "utf8"));
// A plan is one file. A re-plan of part of a stage is a second file, so the manifest names every plan.
const plans = manifest.plans.map((file) => ({ file, text: readFileSync(join(root, file), "utf8") }));
const MARK = /<!-- lobby-track: (\S+) -->/;
const REPO = "repos/{owner}/{repo}";

// ---------- gh ----------

// A request that never left the machine is safe to send again. A read is safe
// to repeat after any network failure. A write that may have arrived is not.
const NEVER_SENT = /TLS handshake timeout|dial tcp|no such host/;
const NETWORK = /connection reset|unexpected EOF|i\/o timeout|timeout awaiting|HTTP 50[234]/;

function ghText(args, input) {
  const isRead = !args.includes("-X");
  for (let attempt = 1; ; attempt++) {
    try {
      return execFileSync("gh", args, {
        input: input === undefined ? undefined : JSON.stringify(input),
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      const text = String(e.stderr ?? "");
      const again = NEVER_SENT.test(text) || (isRead && NETWORK.test(text));
      if (!again || attempt === 5) throw e;
      sleep(1000 * attempt);
    }
  }
}
function gh(args, input) {
  const out = ghText(args, input);
  return out.trim() === "" ? null : JSON.parse(out);
}
const get = (path) => gh(["api", path]);
const getAll = (path) => gh(["api", "--paginate", "--slurp", path]).flat();
const send = (method, path, body) => gh(["api", "-X", method, path, "--input", "-"], body);
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// ---------- the plan, read independently of the manifest ----------

// GitHub's heading anchor: lower case, drop everything but letters, digits,
// spaces, hyphens and underscores, then spaces become hyphens.
const anchor = (heading) =>
  heading.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replace(/ /g, "-");

function planTasks() {
  const all = [];
  for (const { file, text } of plans) {
    const lines = text.split("\n");
    const tasks = [];
    lines.forEach((line, i) => {
      const m = /^### (Task (\S+): .+)$/.exec(line);
      if (m) tasks.push({ task: m[2], heading: m[1], start: i, file });
    });
    tasks.forEach((t, i) => {
      const end = i + 1 < tasks.length ? tasks[i + 1].start : lines.length;
      t.section = lines.slice(t.start, end).join("\n").split(/\n## /)[0];
    });
    all.push(...tasks);
  }
  return all;
}

// Tasks the plan says need the product owner: the "Who runs what" table,
// any step that stops to ask them, and any prerequisite naming them.
function ownerTasksFromPlan(tasks) {
  const owner = new Set();
  const table = plans.map(({ text }) => text.split(/\n## Who runs what[^\n]*\n/)[1]?.split(/\n## /)[0] ?? "").join("\n");
  const num = (t) => parseInt(t, 10);
  for (const row of table.split("\n").filter((l) => l.startsWith("|"))) {
    const cells = row.split("|").map((c) => c.trim());
    if (!/product owner/i.test(cells[2] ?? "")) continue;
    const spec = cells[1].replace(/\([^)]*\)/g, "");
    for (const part of spec.split(",").map((p) => p.trim())) {
      const range = /^(\d+) to (\d+)$/.exec(part);
      if (range) {
        tasks.filter((t) => num(t.task) >= +range[1] && num(t.task) <= +range[2]).forEach((t) => owner.add(t.task));
      } else if (/^\d+b?$/.test(part)) owner.add(part);
    }
  }
  for (const t of tasks) {
    if (/Stop and ask the product owner/.test(t.section)) owner.add(t.task);
    if (/\*\*Prerequisite:\*\*[^\n]*product owner/.test(t.section)) owner.add(t.task);
  }
  // "Prerequisite: as Task N" inherits Task N's prerequisite.
  for (const t of tasks) {
    const m = /\*\*Prerequisite:\*\* as Task (\S+)\./.exec(t.section);
    if (m && owner.has(m[1])) owner.add(t.task);
  }
  return owner;
}

// "Consumes: ... from Task N" lines: what each task says it builds on.
function consumesFromPlan(tasks) {
  const out = new Map();
  for (const t of tasks) {
    const found = new Set();
    for (const line of t.section.split("\n").filter((l) => /^- Consumes:/.test(l))) {
      for (const m of line.matchAll(/Tasks? (\d+b?)/g)) found.add(m[1]);
    }
    out.set(t.task, found);
  }
  return out;
}

// ---------- the manifest ----------

const items = manifest.items;
const byId = new Map(items.map((i) => [i.id, i]));
const managedLabels = new Set(manifest.labels.map((l) => l.name));
const milestoneTitle = (key) => manifest.milestones.find((m) => m.key === key).title;

function titleOf(item, tasks) {
  if (!item.task) return item.title;
  const t = tasks.find((x) => x.task === item.task);
  return t ? t.heading.replace(/`/g, "") : `Task ${item.task}`;
}

function ancestors(id, seen = new Set()) {
  for (const b of byId.get(id)?.blockedBy ?? []) {
    if (!seen.has(b)) { seen.add(b); ancestors(b, seen); }
  }
  return seen;
}

function adrFile(number) {
  return readdirSync(join(root, "docs", "adr")).find((f) => f.startsWith(`${number}-`));
}

function bodyOf(item, tasks, numberOf, repoUrl) {
  const blob = `${repoUrl}/blob/main`;
  const out = [`<!-- lobby-track: ${item.id} -->`];
  if (item.task) {
    const t = tasks.find((x) => x.task === item.task);
    out.push(`**Plan:** [${t.heading}](${blob}/${t.file}#${anchor(t.heading)}). The plan holds the steps. This issue holds the status.`);
  }
  if (item.context) out.push(item.context);
  out.push(`**Run by:** ${item.runBy}`);
  const blockers = item.blockedBy.map((b) => (numberOf.get(b) ? `#${numberOf.get(b)}` : b));
  out.push(`**Blocked by:** ${blockers.length ? blockers.join(", ") : "nothing"}`);
  if (item.realConfig) out.push(`**Real machine:** ${item.realConfig}`);
  if (item.settles) {
    out.push(`**Settles:** [ADR ${item.settles}](${blob}/docs/adr/${adrFile(item.settles)}). When this closes, move that record to Accepted, or write the record that supersedes it.`);
  }
  if (item.adr) out.push(`**Record:** [ADR ${item.adr}](${blob}/docs/adr/${adrFile(item.adr)})`);
  if (item.options) {
    out.push(`### Options\n${item.options.map((o, i) => `${i + 1}. ${o}`).join("\n")}`);
    out.push(`**Recommendation:** ${item.recommendation}`);
  }
  if (item.note) out.push(`**Note:** ${item.note}`);
  out.push(`### Done when\n${item.doneWhen.map((d) => `- [ ] ${d}`).join("\n")}`);
  out.push("Close this issue with a comment that names the commit and the evidence: the test command's output, or the result file's first line.");
  return out.join("\n\n");
}

// Boxes a person ticked on GitHub survive a regenerated body.
const unticked = (body) => (body ?? "").replace(/\r\n/g, "\n").replace(/^- \[[xX]\] /gm, "- [ ] ").trim();
function keepTicks(desired, existing) {
  const ticked = new Set(
    (existing ?? "").replace(/\r\n/g, "\n").split("\n").filter((l) => /^- \[[xX]\] /.test(l)).map((l) => l.slice(6)),
  );
  return desired.split("\n").map((l) => (l.startsWith("- [ ] ") && ticked.has(l.slice(6)) ? `- [x] ${l.slice(6)}` : l)).join("\n");
}

// ---------- GitHub state ----------

function remote() {
  const repoUrl = gh(["repo", "view", "--json", "url"]).url;
  const labels = getAll(`${REPO}/labels?per_page=100`);
  const milestones = getAll(`${REPO}/milestones?state=all&per_page=100`);
  const issues = getAll(`${REPO}/issues?state=all&per_page=100`).filter((i) => !i.pull_request);
  const tracked = new Map();
  const duplicates = [];
  const unknown = [];
  for (const issue of issues) {
    const m = MARK.exec(issue.body ?? "");
    if (!m) continue;
    if (!byId.has(m[1])) unknown.push(issue);
    else if (tracked.has(m[1])) duplicates.push(issue);
    else tracked.set(m[1], issue);
  }
  return { repoUrl, labels, milestones, issues, tracked, duplicates, unknown };
}

function blockedByOnGitHub(number) {
  try {
    return getAll(`${REPO}/issues/${number}/dependencies/blocked_by?per_page=100`).map((i) => i.number);
  } catch (e) {
    if (/HTTP 404/.test(String(e.stderr ?? ""))) return null; // the feature is not available here
    throw e;
  }
}

// ---------- commands ----------

function sync(write) {
  const tasks = planTasks();
  const r = remote();
  const log = (action, what) => console.log(`${write ? "" : "would "}${action}  ${what}`);
  let changes = 0;

  for (const label of manifest.labels) {
    const have = r.labels.find((l) => l.name === label.name);
    if (!have) {
      changes++; log("create label", label.name);
      if (write) send("POST", `${REPO}/labels`, label);
    } else if (have.color !== label.color || (have.description ?? "") !== label.description) {
      changes++; log("update label", label.name);
      if (write) send("PATCH", `${REPO}/labels/${encodeURIComponent(label.name)}`, { new_name: label.name, color: label.color, description: label.description });
    }
  }

  const milestoneNumber = new Map();
  for (const ms of manifest.milestones) {
    const have = r.milestones.find((m) => m.title === ms.title);
    if (have) milestoneNumber.set(ms.key, have.number);
    if (!have) {
      changes++; log("create milestone", ms.title);
      if (write) milestoneNumber.set(ms.key, send("POST", `${REPO}/milestones`, { title: ms.title, description: ms.description }).number);
    } else if ((have.description ?? "") !== ms.description) {
      changes++; log("update milestone", ms.title);
      if (write) send("PATCH", `${REPO}/milestones/${have.number}`, { description: ms.description });
    }
  }

  // Pass 1: every item gets an issue, in manifest order, so numbers follow the plan.
  const numberOf = new Map([...r.tracked].map(([id, issue]) => [id, issue.number]));
  for (const item of items) {
    if (r.tracked.has(item.id)) continue;
    changes++; log("create issue", `${item.id}  ${titleOf(item, tasks)}  [${milestoneTitle(item.milestone)}]  {${item.labels.join(", ")}}  blocked by: ${item.blockedBy.join(", ") || "nothing"}`);
    if (write) {
      const created = send("POST", `${REPO}/issues`, {
        title: titleOf(item, tasks),
        body: `<!-- lobby-track: ${item.id} -->`,
        milestone: milestoneNumber.get(item.milestone),
        labels: item.labels,
      });
      r.tracked.set(item.id, created);
      numberOf.set(item.id, created.number);
      sleep(1200); // stay under GitHub's limit on creating content quickly
    }
  }

  // Pass 2: bodies, titles, labels, milestones and blocker links, now that numbers exist.
  let depsAvailable = true;
  for (const item of items) {
    const issue = r.tracked.get(item.id);
    if (!issue) continue; // dry run before the first write
    const desired = bodyOf(item, tasks, numberOf, r.repoUrl);
    const patch = {};
    if (unticked(issue.body) !== desired) patch.body = keepTicks(desired, issue.body);
    if (issue.title !== titleOf(item, tasks)) patch.title = titleOf(item, tasks);
    if ((issue.milestone?.number ?? null) !== (milestoneNumber.get(item.milestone) ?? null)) patch.milestone = milestoneNumber.get(item.milestone);
    const have = issue.labels.map((l) => l.name);
    const want = [...have.filter((l) => !managedLabels.has(l)), ...item.labels];
    if ([...have].sort().join() !== [...want].sort().join()) patch.labels = want;
    if (Object.keys(patch).length) {
      changes++; log("update issue", `#${issue.number} ${item.id} (${Object.keys(patch).join(", ")})`);
      if (write) send("PATCH", `${REPO}/issues/${issue.number}`, patch);
    }
    if (!depsAvailable) continue;
    const linked = blockedByOnGitHub(issue.number);
    if (linked === null) { depsAvailable = false; console.log("note  blocked-by links are not available on this repository; the issue text carries them"); continue; }
    for (const b of item.blockedBy) {
      const blocker = r.tracked.get(b);
      if (!blocker || linked.includes(blocker.number)) continue;
      changes++; log("link", `#${issue.number} blocked by #${blocker.number}`);
      if (write) send("POST", `${REPO}/issues/${issue.number}/dependencies/blocked_by`, { issue_id: blocker.id });
    }
    // A blocker the manifest no longer names is unlinked, so GitHub never shows a stale one.
    const wanted = item.blockedBy.map((b) => r.tracked.get(b)?.number);
    for (const n of linked.filter((x) => !wanted.includes(x))) {
      const stale = r.issues.find((i) => i.number === n);
      if (!stale) continue;
      changes++; log("unlink", `#${issue.number} is no longer blocked by #${n}`);
      if (write) gh(["api", "-X", "DELETE", `${REPO}/issues/${issue.number}/dependencies/blocked_by/${stale.id}`]);
    }
  }
  console.log(changes === 0 ? "Nothing to change." : `${changes} change${changes === 1 ? "" : "s"}${write ? " made" : " pending. Run again with --write to make them"}.`);
}

function check() {
  const tasks = planTasks();
  const r = remote();
  const problems = [];
  const bad = (text) => problems.push(text);

  // 1. Every task in the plan has one manifest item, and the reverse.
  const planSet = new Set(tasks.map((t) => t.task));
  const itemTasks = items.filter((i) => i.task).map((i) => i.task);
  for (const t of planSet) if (!itemTasks.includes(t)) bad(`plan Task ${t} has no item in items.json`);
  for (const t of itemTasks) if (!planSet.has(t)) bad(`items.json names Task ${t}, which the plan does not have`);
  if (planSet.size !== tasks.length) bad("two plans have a task with the same number");
  if (new Set(items.map((i) => i.id)).size !== items.length) bad("items.json has a repeated id");

  // 2. Blockers exist and never form a loop.
  for (const item of items) {
    for (const b of item.blockedBy) if (!byId.has(b)) bad(`${item.id} is blocked by ${b}, which does not exist`);
    if (ancestors(item.id).has(item.id)) bad(`${item.id} is blocked by itself through a loop`);
  }

  // 3. What the plan says a task consumes is somewhere upstream of it.
  for (const [task, consumed] of consumesFromPlan(tasks)) {
    const up = ancestors(`T${task}`);
    for (const c of consumed) if (c !== task && !up.has(`T${c}`)) bad(`the plan says Task ${task} consumes Task ${c}, but T${c} is not upstream of T${task}`);
  }

  // 4. The needs-owner label matches what the plan says.
  const ownerPlan = ownerTasksFromPlan(tasks);
  for (const item of items.filter((i) => i.task)) {
    const labelled = item.labels.includes("needs-owner");
    if (ownerPlan.has(item.task) && !labelled) bad(`the plan says Task ${item.task} needs the product owner, but ${item.id} lacks needs-owner`);
    if (!ownerPlan.has(item.task) && labelled) bad(`${item.id} has needs-owner, but the plan does not say Task ${item.task} needs the product owner`);
  }

  // 5. Every plan link lands on a heading GitHub actually rendered.
  const refAt = process.argv.indexOf("--ref");
  const ref = refAt > 0 ? process.argv[refAt + 1] : "main";
  for (const { file } of plans) {
    const html = ghText(["api", `${REPO}/contents/${file}?ref=${ref}`, "-H", "Accept: application/vnd.github.html"]);
    for (const t of tasks.filter((x) => x.file === file)) {
      if (!html.includes(`#${anchor(t.heading)}"`)) bad(`no rendered heading on ${ref} for the link to "${t.heading}"`);
    }
  }

  // 6. Every item has exactly one issue that matches the manifest.
  const numberOf = new Map([...r.tracked].map(([id, issue]) => [id, issue.number]));
  for (const issue of r.duplicates) bad(`#${issue.number} repeats a marker another issue already has`);
  for (const issue of r.unknown) bad(`#${issue.number} carries a marker items.json does not know`);
  let depsAvailable = true;
  for (const item of items) {
    const issue = r.tracked.get(item.id);
    if (!issue) { bad(`${item.id} has no issue`); continue; }
    const n = `#${issue.number} (${item.id})`;
    if (issue.title !== titleOf(item, tasks)) bad(`${n} title differs from the plan`);
    if (issue.milestone?.title !== milestoneTitle(item.milestone)) bad(`${n} is in milestone "${issue.milestone?.title}", expected "${milestoneTitle(item.milestone)}"`);
    const have = issue.labels.map((l) => l.name).filter((l) => managedLabels.has(l)).sort().join();
    if (have !== [...item.labels].sort().join()) bad(`${n} labels are {${have}}, expected {${[...item.labels].sort().join()}}`);
    if (unticked(issue.body) !== bodyOf(item, tasks, numberOf, r.repoUrl)) bad(`${n} text differs from items.json`);
    if (!depsAvailable) continue;
    const linked = blockedByOnGitHub(issue.number);
    if (linked === null) { depsAvailable = false; continue; }
    const want = item.blockedBy.map((b) => numberOf.get(b)).sort().join();
    if ([...linked].sort().join() !== want) bad(`${n} blocked-by links are [${linked}], expected [${want}]`);
    if (issue.state === "closed") {
      for (const b of item.blockedBy) if (r.tracked.get(b)?.state === "open") bad(`${n} is closed while its blocker ${b} is still open`);
    }
  }

  // 7. GitHub's own milestone counts agree with the manifest.
  for (const ms of manifest.milestones) {
    const have = r.milestones.find((m) => m.title === ms.title);
    const want = items.filter((i) => i.milestone === ms.key).length;
    if (!have) bad(`milestone "${ms.title}" does not exist`);
    else if (have.open_issues + have.closed_issues !== want) bad(`milestone "${ms.title}" holds ${have.open_issues + have.closed_issues} issues, expected ${want}`);
  }

  if (!depsAvailable) console.log("note  blocked-by links are not available on this repository, so they were not compared");
  if (problems.length) {
    console.log(`${problems.length} problem${problems.length === 1 ? "" : "s"}:`);
    for (const p of problems) console.log(`  - ${p}`);
    process.exitCode = 1;
  } else {
    console.log(`OK: ${tasks.length} plan tasks, ${items.length} issues, ${manifest.milestones.length} milestones, all in step.`);
  }
}

function status() {
  const tasks = planTasks();
  const r = remote();
  for (const ms of manifest.milestones) {
    const mine = items.filter((i) => i.milestone === ms.key);
    const closed = mine.filter((i) => r.tracked.get(i.id)?.state === "closed").length;
    console.log(`${ms.title}: ${closed} of ${mine.length} closed`);
  }
  const open = (id) => r.tracked.get(id)?.state !== "closed";
  const ready = items.filter((i) => open(i.id) && i.blockedBy.every((b) => !open(b)));
  const line = (i) => `  #${r.tracked.get(i.id)?.number ?? "?"}  ${titleOf(i, tasks)}`;
  console.log("\nReady now, waiting on the product owner:");
  console.log(ready.filter((i) => i.labels.includes("needs-owner")).map(line).join("\n") || "  nothing");
  console.log("\nReady now, for the executor:");
  console.log(ready.filter((i) => !i.labels.includes("needs-owner")).map(line).join("\n") || "  nothing");
}

const [command, flag] = process.argv.slice(2);
if (command === "sync") sync(flag === "--write");
else if (command === "check") check();
else if (command === "status") status();
else {
  console.log("usage: node scripts/tracking/track.mjs sync [--write] | check | status");
  process.exitCode = 2;
}
