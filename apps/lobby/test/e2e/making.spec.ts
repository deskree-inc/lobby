import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// Making an app from the person's words (ADR 0104) in the real app, on a stand-in agent whose answers are files a test
// writes: asking, following it, trying it, changing it, and adding it through Settings' review.

const LOADED = { timeout: 15_000 };
const FAKE = path.join(__dirname, "../fakes/fake-maker.mjs");
let app: ElectronApplication | undefined;
let temps: string[] = [];
const temp = (prefix: string) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
};
test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = undefined;
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

const file = (name: string, text: string) => `=== FILE ${name} ===\n${text}\n=== END FILE ===\n`;
const manifest = (over: object = {}) => JSON.stringify({ id: "tea-timer", name: "Tea timer", version: "1.0.0", description: "Times a cup of tea.",
  icon: "icon.svg", page: "page.html", permissions: ["commands"], ...over });
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Tea</title><link rel="stylesheet" href="/_lobby/tokens.css"></head>
<body><h1>Tea timer</h1><button id="go">Start</button><p id="said"></p><script src="page.js"></script></body></html>`;
// Saves, and says what every call that would act is answered.
const SCRIPT = `const said = document.getElementById("said");
document.getElementById("go").addEventListener("click", async () => {
  const n = ((await window.lobby.state.get("cups")) ?? 0) + 1;
  await window.lobby.state.set("cups", n);
  const ran = await window.lobby.commands.run(["touch", "ran"]);
  const web = await fetch("https://example.com/").then(() => "reached", () => "refused");
  const own = await fetch("lobby.json").then((r) => r.json()).then((m) => m.id, () => "refused");
  said.textContent = "Cups: " + n + ". Run: " + ran.reason + " Web: " + web + ". Own: " + own;
});`;
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="green"/></svg>`;
const APP = `I read the guide.\n\n${file("lobby.json", manifest())}${file("page.html", PAGE)}${file("page.js", SCRIPT)}${file("icon.svg", ICON)}`
  + "=== NOTES ===\n- A cup takes <b>three</b> minutes.\n=== END NOTES ===\n";

interface Opened { page: Page; answers: string; userData: string; errors: string[] }
async function open(env: Record<string, string> = {}, { agent = true, userData = temp("lobby-e2e-") } = {}): Promise<Opened> {
  const answers = temp("lobby-e2e-answers-");
  const bin = temp("lobby-e2e-bin-");
  if (agent) fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  fs.symlinkSync(execFileSync("sh", ["-c", "command -v git"]).toString().trim(), path.join(bin, "git"));
  // A public list with one app on it, so a search has something not to find.
  const repo = temp("lobby-e2e-community-");
  fs.mkdirSync(path.join(repo, "radar"));
  fs.writeFileSync(path.join(repo, "radar", "lobby.json"), JSON.stringify({ id: "radar", name: "PR radar", version: "1.0.0", description: "Pull requests.", page: "page.html" }));
  fs.writeFileSync(path.join(repo, "radar", "page.html"), "<!doctype html><title>x</title>");
  fs.writeFileSync(path.join(repo, "catalog.json"), JSON.stringify({ microapps: [{ path: "radar", group: "code", line: "See which pull requests wait." }], picks: [] }));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Lobby", "-c", "user.email=lobby", "-C", repo, ...args]);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "community");
  git("archive", "--format=tar.gz", "--prefix=deskree-inc-lobby-microapps-0000000/", "-o", path.join(bin, "community.tar.gz"), "HEAD");
  app = await launchLobby({ args: ["."], env: { ...process.env as Record<string, string>, PATH: `${bin}:/bin`, SHELL: "", LOBBY_USER_DATA: userData,
    LOBBY_MICROAPPS_DIR: temp("lobby-e2e-microapps-"), LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
    LOBBY_TEST_COMMUNITY_ARCHIVE: path.join(bin, "community.tar.gz"), FAKE_MAKER_DIR: answers, ...env } });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.getByRole("button", { name: "Add apps" }).click();
  await page.getByRole("menuitem", { name: "Community apps" }).click();
  await expect(page.getByRole("searchbox", { name: "Search apps" })).toBeVisible(LOADED);
  return { page, answers, userData, errors };
}

const community = (page: Page) => page.locator(".x-community");
const say = (dir: string, kind: string, text: string) => fs.writeFileSync(path.join(dir, `${kind}.txt`), text);
const prompts = (dir: string): string[] => fs.readFileSync(path.join(dir, "prompts.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as string);

async function ask(page: Page, words: string): Promise<void> {
  await community(page).getByRole("button", { name: "Make an app" }).click();
  await community(page).getByRole("textbox", { name: "What should the app do?" }).fill(words);
  await community(page).getByRole("button", { name: "Make this app" }).click();
}
const heading = (page: Page) => community(page).locator("h1");
const ready = (page: Page) => expect(community(page).getByRole("button", { name: "Review and add" })).toBeVisible(LOADED);
const trying = async () => (await Promise.all(app!.windows().map(async (w) => ((await w.title().catch(() => "")) !== "" && w.url().startsWith("lobby-app://m-") ? w : undefined)))).find((w) => w !== undefined);

test("an app asked for in words is written, tried with nothing it does reaching anything, and added through the review", async () => {
  const { page, answers, userData, errors } = await open();
  say(answers, "write", APP);
  await ask(page, "words-marker: a timer for tea");
  await ready(page);
  await expect(heading(page)).toHaveText("Tea timer");
  await expect(community(page).locator(".x-comm-ready")).toContainText("Lobby’s check found no error");
  await expect(community(page).locator(".x-comm-ready")).toContainText("It opens without an error");
  await expect(community(page).locator(".x-comm-ready")).toContainText("Claude Code read it through");
  // The agent's words are text, never markup.
  await expect(community(page).locator(".x-making-notes li")).toHaveText("A cup takes <b>three</b> minutes.");
  await expect(community(page).locator(".x-making-pic img")).not.toHaveJSProperty("naturalWidth", 0);
  await expect(community(page).locator(".x-comm-reach")).toContainText("Run programs");
  // Both tasks only read, and neither was given a way to ask for more.
  const launches = fs.readFileSync(path.join(answers, "args.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; cwd: string });
  expect(launches).toHaveLength(2);
  for (const l of launches) {
    expect(l.cwd).toBe(path.join(userData, "making", "1"));
    const allowed = l.args.indexOf("--allowedTools");
    expect(l.args.slice(allowed, allowed + 6)).toEqual(["--allowedTools", "Read", "Glob", "Grep", "--permission-prompts", "none"]);
    expect(l.args).not.toContain("--permission-prompt-tool");
  }

  await community(page).getByRole("button", { name: "Try Tea timer" }).click();
  await expect.poll(trying, LOADED).toBeTruthy();
  const tried = (await trying())!;
  await tried.getByRole("button", { name: "Start" }).click();
  await expect(tried.locator("#said")).toHaveText("Cups: 1. Run: Switched off while you try the app. Web: refused. Own: tea-timer");
  await tried.getByRole("button", { name: "Start" }).click();
  await expect(tried.locator("#said")).toContainText("Cups: 2.");
  expect(await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()))).toContain("Trying Tea timer: nothing is kept");
  await tried.close();
  // Opened again, it has forgotten.
  await community(page).getByRole("button", { name: "Try Tea timer" }).click();
  await expect.poll(trying, LOADED).toBeTruthy();
  const again = (await trying())!;
  await again.getByRole("button", { name: "Start" }).click();
  await expect(again.locator("#said")).toContainText("Cups: 1.");

  await community(page).getByRole("button", { name: "Review and add" }).click();
  await expect.poll(() => app!.windows().some((w) => w.url().startsWith("lobby-app://settings/")), LOADED).toBe(true);
  const settings = app!.windows().find((w) => w.url().startsWith("lobby-app://settings/"))!;
  const review = settings.locator("dialog[open]");
  await expect(review).toContainText("Tea timer", LOADED);
  await expect(review).toContainText("Run programs");
  await review.getByRole("button", { name: "Add app" }).click();
  await expect(settings.getByRole("heading", { name: "Tea timer" })).toBeVisible(LOADED);
  // Added with nothing on that it didn't get a yes for; what it was made in is gone, and so is its window.
  await expect.poll(() => fs.readdirSync(path.join(userData, "making")), LOADED).toEqual([]);
  expect(fs.existsSync(path.join(userData, "microapps", "tea-timer", "page.js"))).toBe(true);
  expect(await trying()).toBeUndefined();
  expect(fs.readFileSync(path.join(userData, "grants.json"), "utf8")).not.toMatch(/"commands":\s*(true|\{[^}]*"on":\s*true)/);
  expect(errors).toEqual([]);
});

test("what the page does wrong when it opens and what the reading finds go back to the agent once", async () => {
  const { page, answers } = await open();
  say(answers, "write", APP.replace(SCRIPT, "notThere();"));
  say(answers, "read", "PROBLEM: The timer never rings.\nPROBLEM: It forgets the time.");
  say(answers, "fix", file("page.js", SCRIPT));
  say(answers, "again", "STILL THERE: 2");
  await ask(page, "a timer for tea");
  await ready(page);
  const all = prompts(answers);
  expect(all).toHaveLength(4);
  expect(all[2]).toContain("1. While it was open, the page reported: Uncaught ReferenceError: notThere is not defined (page.js, line 1)");
  expect(all[2]).toContain("2. The timer never rings.");
  await expect(community(page).locator(".x-making-open li")).toHaveText(["It forgets the time."]);
  await expect(community(page).getByText("2 things were put right")).toBeVisible();
  // One more round is the person's to ask for.
  say(answers, "read", "NOTHING FOUND");
  await community(page).getByRole("button", { name: "Ask to fix it" }).click();
  await expect(community(page).locator(".x-making-open")).toHaveCount(0, LOADED);
  await ready(page);
  await expect(community(page).locator(".x-making-open")).toHaveCount(0);
});

test("an app is followed while it is written, and a dot on the tab says it is finished to a person on Home", async () => {
  const { page, answers } = await open();
  say(answers, "write", APP);
  fs.writeFileSync(path.join(answers, "hold"), "");
  await ask(page, "a timer for tea");
  await expect(heading(page)).toHaveText("Making your app");
  await expect(heading(page)).toBeFocused();
  await expect(community(page).locator(".x-making-steps li[aria-current=step]")).toContainText("Write the app");
  await expect(community(page).locator(".x-making-steps li[aria-current=step] .line")).toHaveText(/^Writing \S+ · \d files? so far$/, LOADED);
  await page.locator(".c-tab.home, .x-home-tab").first().click();
  fs.rmSync(path.join(answers, "hold"));
  const tab = page.getByRole("tab", { name: /Community: an app you asked for is finished/ });
  await expect(tab).toBeVisible(LOADED);
  await tab.click();
  await ready(page);
  await expect(page.getByRole("tab", { name: "Community", exact: true })).toBeVisible();
});

test("stopped, it keeps what was written and goes on from it; deleted, it is gone", async () => {
  const { page, answers, userData } = await open();
  say(answers, "write", APP);
  fs.writeFileSync(path.join(answers, "hold"), "");
  await ask(page, "a timer for tea");
  await expect(community(page).locator(".x-making-steps .line")).toContainText("so far", LOADED);
  await community(page).getByRole("button", { name: "Stop" }).click();
  await expect(heading(page)).toHaveText("You stopped Tea timer", LOADED);
  await expect(community(page)).toContainText("kept for the next try");
  fs.rmSync(path.join(answers, "hold"));
  await expect(community(page).getByRole("textbox", { name: "What it should do" })).toHaveValue("a timer for tea");
  await community(page).getByRole("button", { name: "Try again" }).click();
  await ready(page);
  await community(page).getByRole("button", { name: "Delete this app" }).click();
  await community(page).getByRole("button", { name: "Delete it" }).click();
  await expect(heading(page)).toHaveText("What would you like to do?");
  await expect.poll(() => fs.readdirSync(path.join(userData, "making")), LOADED).toEqual([]);
});

test("a change is asked for in words, and an app waits at the top of Community through a restart without them", async () => {
  const { page, answers, userData } = await open();
  say(answers, "write", APP);
  say(answers, "change", file("lobby.json", manifest({ name: "Green tea timer" })));
  await ask(page, "words-marker: a timer for tea");
  await ready(page);
  await community(page).getByRole("textbox", { name: "Want something different?" }).fill("change-marker: call it green");
  await community(page).getByRole("button", { name: "Ask for this change" }).click();
  await expect(heading(page)).toHaveText("Green tea timer", LOADED);
  await ready(page);
  await expect(community(page).getByRole("textbox", { name: "Want something different?" })).toHaveValue("");
  await app!.close();
  // Nothing the person typed is in Lobby's folder, by any name.
  const grep = (word: string) => { try { return execFileSync("grep", ["-rl", word, userData]).toString(); } catch { return ""; } };
  expect(grep("words-marker")).toBe("");
  expect(grep("change-marker")).toBe("");
  const next = await open({}, { userData });
  const row = community(next.page).locator(".x-making-shelf .x-comm-row");
  await expect(row).toContainText("Green tea timer", LOADED);
  await expect(row).toContainText("Ready to try");
  await row.click();
  await ready(next.page);
});

test("a search that finds nothing has its words ready to be made, and an agent that isn't there is said beforehand", async () => {
  const { page } = await open({}, { agent: false });
  await page.getByRole("searchbox", { name: "Search apps" }).fill("water my plants");
  await expect(community(page).getByRole("heading", { name: "No app does this yet" })).toBeVisible();
  const words = community(page).getByRole("textbox", { name: "What should the app do?" });
  await expect(words).toHaveValue("water my plants");
  await expect(community(page).getByText("Lobby can’t find Claude Code’s command-line program, so it can’t make the app here.")).toBeVisible();
  await expect(community(page).getByRole("button", { name: "Make this app" })).toBeDisabled();
  // Copying for another agent still works, with Lobby's guide.
  await words.fill("water my plants, by room");
  await community(page).getByRole("button", { name: "Copy for another agent" }).click();
  await expect(community(page).getByText(/^Copied, with Lobby’s guide/)).toBeVisible();
  const copied = await app!.evaluate(({ clipboard }) => clipboard.readText());
  expect(copied.startsWith("Make me a Lobby app for this: water my plants, by room.\n\n")).toBe(true);
  expect(copied).toContain("lobby.json");
  await community(page).getByRole("button", { name: "Choose an agent" }).click();
  await expect.poll(() => app!.windows().some((w) => w.url().startsWith("lobby-app://settings/")), LOADED).toBe(true);
  const settings = app!.windows().find((w) => w.url().startsWith("lobby-app://settings/"))!;
  await expect(settings.getByRole("heading", { name: "Agents", exact: true }).first()).toBeVisible(LOADED);
});

test("made from a search, it is on the list again and not behind the search, and the tab says when it finishes out of sight", async () => {
  const { page, answers } = await open();
  say(answers, "write", APP);
  fs.writeFileSync(path.join(answers, "hold"), "");
  const search = page.getByRole("searchbox", { name: "Search apps" });
  await search.fill("water my plants");
  await community(page).getByRole("button", { name: "Make this app" }).click();
  await expect(community(page).locator(".x-making-steps .line")).toContainText("so far", LOADED);
  await community(page).getByRole("button", { name: "Community", exact: true }).click();
  await expect(search).toHaveValue("");
  await expect(community(page).locator(".x-making-shelf .x-comm-row")).toBeVisible();
  // Another request can't be sent meanwhile, and the page says so before it is written.
  await search.fill("walk my dog");
  await expect(community(page).getByText("Lobby is making another app.")).toBeVisible();
  await expect(community(page).getByRole("button", { name: "Make this app" })).toBeDisabled();
  await expect(page.locator(".x-commtab")).not.toHaveClass(/has-news/);
  fs.rmSync(path.join(answers, "hold"));
  await expect(page.locator(".x-commtab")).toHaveClass(/has-news/, LOADED);
  await expect(community(page).getByRole("textbox", { name: "What should the app do?" })).toHaveValue("walk my dog");
  await expect(community(page).getByRole("button", { name: "Make this app" })).toBeEnabled();
  await search.fill("");
  await expect(page.locator(".x-commtab")).not.toHaveClass(/has-news/);
  await expect(community(page).locator(".x-making-shelf .x-comm-row")).toContainText("Ready to try");
});

test("a window that tries an app closes with Lobby's", async () => {
  const { page, answers } = await open();
  say(answers, "write", APP);
  await ask(page, "a timer for tea");
  await ready(page);
  await community(page).getByRole("button", { name: "Try Tea timer" }).click();
  const titles = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()));
  await expect.poll(titles, LOADED).toContain("Trying Tea timer: nothing is kept");
  // Kept running without a window, as on a Mac, so what is left can be looked at.
  await app!.evaluate(({ app: electron }) => { electron.removeAllListeners("window-all-closed"); electron.on("window-all-closed", () => undefined); });
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("lobby-app://board/"))!.close());
  await expect.poll(titles, LOADED).toEqual([]);
});

test("an app that asks for the web isn't faulted for being without it while it is tried, and no name is looked up for it", async () => {
  const { page, answers } = await open();
  const net = path.join(temp("lobby-e2e-net-"), "net.json");
  await app!.evaluate(async ({ app: electron, session }, file) => {
    // Every session's lookups are in the one log, so it is on before the app being made is opened.
    electron.on("session-created", (s) => { void s.netLog.startLogging(`${file}.${Date.now()}.${Math.random()}`); });
    await session.defaultSession.netLog.startLogging(file);
  }, net);
  say(answers, "write", APP.replace(manifest(), manifest({ network: ["weather.example.com"], permissions: [] }))
    .replace(SCRIPT, `fetch("https://weather.example.com/now").catch(() => { document.getElementById("said").textContent = "No weather yet."; });
      for (const rel of ["dns-prefetch", "preconnect"]) { const l = document.createElement("link"); l.rel = rel; l.href = "https://lookup-marker.example.com"; document.head.append(l); }`));
  await ask(page, "the weather with my tea");
  await ready(page);
  await expect(community(page).locator(".x-comm-ready")).toContainText("It opens without an error");
  await expect(community(page).locator(".x-comm-reach")).toContainText("Connect to weather.example.com");
  await app!.close();
  const logs = fs.readdirSync(path.dirname(net));
  expect(logs.length).toBeGreaterThan(1);
  for (const f of logs) expect(fs.readFileSync(path.join(path.dirname(net), f), "utf8")).not.toContain("lookup-marker");
});
