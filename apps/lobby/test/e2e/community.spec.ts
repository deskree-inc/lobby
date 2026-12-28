import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

// The Community page (ADR 0098) in the real app, over a public repository of four small apps made here: what it opens
// on, search, what is ready on this computer, and an app's page. Adding one is in import.spec.ts.

const LOADED = { timeout: 15_000 };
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

// A 1x1 PNG: the page draws a picture where there is one.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const MANIFESTS: Record<string, Record<string, unknown>> = {
  rehearsal: { name: "Rehearsal", description: "Practise a hard conversation.", permissions: ["agent-read"] },
  radar: { name: "PR radar", description: "Pull requests.", permissions: ["notifications", "commands", "sessions"] },
  siege: { name: "City siege", description: "Monsters.", uses: [{ microapp: "radar", tools: ["list_prs"] }] },
  ahead: { name: "Ahead", description: "From the future." },
};
const CATALOG = {
  microapps: [
    { path: "radar", group: "code", line: "See which pull requests wait for you.", search: ["review", "github"], needs: ["gh"], screens: ["shot.png"] },
    { path: "rehearsal", group: "think", line: "Practise a hard conversation before you have it.", search: ["prepare", "talk"], screens: ["shot.png", "shot.png"] },
    { path: "siege", group: "play", line: "Your real problems, as monsters." },
    { path: "ahead", group: "play", line: "For a Lobby not made yet.", lobby: "99.0.0" },
  ],
  picks: ["rehearsal"],
};

// `gh` puts a stand-in gh on the PATH, which Lobby finds and never starts; `agents` is how many apps the group "Follow my
// agents" has, each with a picture.
async function openCommunity({ gh = false, agents = 0 } = {}): Promise<{ page: Page; errors: string[]; ghRan: string; bin: string }> {
  const repo = temp("lobby-e2e-community-");
  const more = Array.from({ length: agents }, (_, i) => `agent-${i + 1}`);
  const manifests = { ...MANIFESTS, ...Object.fromEntries(more.map((id) => [id, { name: id, description: "One more." }])) };
  const microapps = [...CATALOG.microapps, ...more.map((id) => ({ path: id, group: "agents", line: "One more.", screens: ["shot.png"] }))];
  for (const [id, m] of Object.entries(manifests)) {
    fs.mkdirSync(path.join(repo, id));
    fs.writeFileSync(path.join(repo, id, "lobby.json"), JSON.stringify({ id, version: "1.0.0", page: "page.html", ...m }));
    fs.writeFileSync(path.join(repo, id, "page.html"), "<!doctype html><title>x</title>");
  }
  fs.writeFileSync(path.join(repo, "shot.png"), PNG);
  fs.writeFileSync(path.join(repo, "catalog.json"), JSON.stringify({ ...CATALOG, microapps }));
  const bin = temp("lobby-e2e-bin-");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Lobby", "-c", "user.email=lobby", "-C", repo, ...args]);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "community");
  git("archive", "--format=tar.gz", "--prefix=deskree-inc-lobby-microapps-0000000/", "-o", path.join(bin, "community.tar.gz"), "HEAD");
  const ghRan = path.join(bin, "gh-ran");
  if (gh) fs.writeFileSync(path.join(bin, "gh"), `#!/bin/sh\ntouch "${ghRan}"\n`, { mode: 0o755 });
  // git and nothing else beside the stand-ins, so a gh on this machine is not found.
  fs.symlinkSync(execFileSync("sh", ["-c", "command -v git"]).toString().trim(), path.join(bin, "git"));
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      PATH: bin,
      SHELL: "",
      LOBBY_USER_DATA: temp("lobby-e2e-"),
      LOBBY_MICROAPPS_DIR: temp("lobby-e2e-microapps-"),
      LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json"),
      LOBBY_TEST_COMMUNITY_ARCHIVE: path.join(bin, "community.tar.gz"),
    },
  });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.getByRole("button", { name: "Add apps" }).click();
  await page.getByRole("menuitem", { name: "Community apps" }).click();
  await expect(page.getByRole("searchbox", { name: "Search apps" })).toBeVisible(LOADED);
  return { page, errors, ghRan, bin };
}

const community = (page: Page) => page.locator(".x-community");
const card = (page: Page, id: string) => community(page).locator(`.x-comm-card[data-id="${id}"]`);
const search = (page: Page) => page.getByRole("searchbox", { name: "Search apps" });

test("Community opens on the hand-picked apps, then a shelf a group with each app's picture, line and highest risk", async () => {
  const { page, errors } = await openCommunity();
  await expect(community(page).locator("h1")).toHaveText("What would you like to do?");
  await expect(community(page).locator('.x-comm-pick[data-id="rehearsal"]')).toBeVisible();
  await expect(community(page).locator(".x-comm-shelf h2")).toHaveText(["Think it through", "Understand code", "Play"]);
  await expect(card(page, "radar").locator("img").first()).toHaveJSProperty("naturalWidth", 1);
  await expect(card(page, "radar")).toContainText("See which pull requests wait for you.");
  await expect(card(page, "radar")).toContainText("Runs programs");
  await expect(card(page, "siege")).not.toContainText("Runs programs");
  // A group's own page, and back to everything.
  await community(page).getByRole("button", { name: "Play", exact: true }).click();
  await expect(community(page).locator(".x-comm-card")).toHaveCount(2);
  await expect(community(page).locator(".x-comm-pick")).toHaveCount(0);
  await community(page).getByRole("button", { name: "Everything" }).click();
  await expect(community(page).locator(".x-comm-card")).toHaveCount(4);
  // As a list, and still a list after an app's page.
  await community(page).getByRole("button", { name: "Show as a list" }).click();
  await expect(community(page).locator(".x-comm-row")).toHaveCount(4);
  await community(page).locator('.x-comm-row[data-id="siege"]').click();
  await expect(community(page).locator("h1")).toHaveText("City siege");
  await community(page).getByRole("button", { name: "Community", exact: true }).click();
  await expect(community(page).locator('.x-comm-row[data-id="siege"]')).toBeFocused();
  expect(errors).toEqual([]);
});

test("search finds an app by what it is for, from the / key, and keeps the words through an app's page", async () => {
  const { page } = await openCommunity();
  await page.keyboard.press("/");
  await expect(search(page)).toBeFocused();
  await expect(search(page)).toHaveValue("");
  // Letter by letter, it never says that no app does it on the way there.
  for (const letter of "prepare for a hard talk") {
    await page.keyboard.type(letter);
    await expect(community(page).getByRole("heading", { name: "No app does this yet" })).toHaveCount(0, { timeout: 1 });
  }
  await expect(community(page).locator(".x-comm-card")).toHaveCount(1);
  await expect(search(page)).toBeFocused();
  await expect(community(page).getByRole("status")).toHaveText("1 app found");
  await card(page, "rehearsal").click();
  await community(page).getByRole("button", { name: "Community", exact: true }).click();
  await expect(search(page)).toHaveValue("prepare for a hard talk");
  await expect(card(page, "rehearsal")).toBeFocused();
  await community(page).getByRole("button", { name: "Clear" }).click();
  await expect(community(page).locator(".x-comm-card")).toHaveCount(4);
  await expect(search(page)).toBeFocused();
});

test("a finished word that no app has says so, however short", async () => {
  const { page } = await openCommunity();
  await search(page).fill("vr ");
  await expect(community(page).getByRole("heading", { name: "No app does this yet" })).toBeVisible();
});

test("when no app does it, the closest are shown and a request goes to the clipboard with Lobby's guide", async () => {
  const { page } = await openCommunity();
  await search(page).fill("prepare a wedding");
  await expect(community(page).getByRole("heading", { name: "No app does this yet" })).toBeVisible();
  await expect(card(page, "rehearsal")).toBeVisible();
  const words = community(page).getByRole("textbox", { name: "What should the app do?" });
  await expect(words).toHaveValue("prepare a wedding");
  await words.fill("Plan a wedding, with a guest list.");
  await community(page).getByRole("button", { name: "Copy for another agent" }).click();
  await expect(community(page).getByText(/^Copied, with Lobby’s guide/)).toBeVisible();
  const copied = await app!.evaluate(({ clipboard }) => clipboard.readText());
  expect(copied.startsWith("Make me a Lobby app for this: Plan a wedding, with a guest list.\n\n")).toBe(true);
  expect(copied).toContain("lobby.json");
});

test("what is ready on this computer: a missing gh and a newer Lobby are steps left, and Ready only hides those apps", async () => {
  const { page } = await openCommunity();
  await expect(community(page).locator(".x-comm-bar")).toContainText("2 of 4 apps are ready on this computer");
  await expect(card(page, "radar")).toContainText("One step left: GitHub’s gh tool");
  await community(page).getByRole("switch", { name: "Ready only" }).click();
  await expect(community(page).locator(".x-comm-card")).toHaveCount(2);
  await community(page).getByRole("switch", { name: "Ready only" }).click();
  await card(page, "radar").click();
  await expect(community(page).locator(".x-comm-ready")).toContainText("Needs GitHub’s gh tool");
  await community(page).getByRole("button", { name: "Community", exact: true }).click();
  // Too old a Lobby: updating comes first, in place of adding.
  await card(page, "ahead").click();
  await expect(community(page).getByRole("button", { name: "Update Lobby first" })).toBeVisible();
  await expect(community(page).getByRole("button", { name: "Review and add" })).toHaveCount(0);
});

test("a gh installed meanwhile is found on coming back to Lobby, and the keyboard stays where it was", async () => {
  const { page, bin } = await openCommunity();
  await card(page, "radar").click();
  const ready = community(page).locator(".x-comm-ready");
  await expect(ready).toContainText("Needs GitHub’s gh tool");
  await expect(community(page).locator("h1")).toBeFocused();
  fs.writeFileSync(path.join(bin, "gh"), "#!/bin/sh\n", { mode: 0o755 });
  // Main looks at most every five seconds.
  await expect.poll(async () => {
    await page.evaluate(() => { window.dispatchEvent(new Event("focus")); });
    return ready.textContent();
  }, LOADED).toContain("GitHub’s gh tool is installed");
  await expect(community(page).locator("h1")).toBeFocused();
});

test("a gh that is there is a tick, and is never started", async () => {
  const { page, ghRan } = await openCommunity({ gh: true });
  await expect(community(page).locator(".x-comm-bar")).toContainText("3 of 4 apps are ready on this computer");
  await card(page, "radar").click();
  await expect(community(page).locator(".x-comm-ready")).toContainText("GitHub’s gh tool is installed");
  expect(fs.existsSync(ghRan)).toBe(false);
});

test("an app's page: its pictures stay where they are put, what it can reach has the riskiest first, and other apps go by name", async () => {
  const { page } = await openCommunity();
  await card(page, "rehearsal").click();
  const second = community(page).getByRole("button", { name: "Picture 2 of 2" });
  await second.click();
  await expect(second).toHaveAttribute("aria-pressed", "true");
  await expect(community(page).locator(".x-comm-big img")).toHaveAttribute("src", "/_community/rehearsal/screen-1");
  await community(page).getByRole("button", { name: "Community", exact: true }).click();

  await card(page, "radar").click();
  const places = community(page).locator(".x-comm-reach > li");
  await expect(places.locator("h3")).toHaveText(["This computer", "Your agents", "Other people", "The internet"]);
  await expect(places.nth(0).locator("li")).toHaveText([/^Run programs/, /^Show notifications/]);
  await expect(places.nth(0).getByText("Highest risk")).toBeAttached();
  await expect(places.nth(2)).toContainText("Doesn’t ask for this.");
  await expect(places.nth(3)).toContainText("Names no outside address. What it runs can still go online.");
  await community(page).getByRole("button", { name: "Community", exact: true }).click();

  await card(page, "siege").click();
  const other = community(page).locator(".x-comm-with").getByRole("button", { name: /PR radar/ });
  await other.click();
  await expect(community(page).locator("h1")).toHaveText("PR radar");
  await expect(community(page).locator("h1")).toBeFocused();
});

// The page at a window's size, in the page's own pixels: zooming out makes room that a build machine's screen hasn't.
async function sized(page: Page, width: number, height: number): Promise<void> {
  await app!.evaluate(({ BrowserWindow }, [w, h]) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    const zoom = Math.max(0.4, 1220 / w!);
    window.setMinimumSize(1, 1);
    window.setContentSize(Math.round(w! * zoom), Math.round(h! * zoom));
    window.webContents.setZoomFactor(zoom);
  }, [width, height]);
  // The least a window's height can be on a small screen is taken as it comes: what is checked goes by the width.
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeGreaterThan(width - 6);
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThan(width + 6);
}
const width = async (page: Page, selector: string) => (await community(page).locator(selector).first().boundingBox())!.width;
const sideways = (page: Page) => community(page).evaluate((e) => e.scrollWidth - e.clientWidth);

test("the page fits the window: wider, its pictures grow and a shelf shows a full row; narrower, nothing is cut off", async () => {
  const { page } = await openCommunity({ agents: 6 });
  const shelf = community(page).locator(".x-comm-shelf", { has: page.getByRole("heading", { name: "Follow my agents" }) });
  const shown = shelf.locator(".x-comm-card:visible");
  const cards: number[] = [];
  for (const [w, h, apps] of [[1220, 748, 3], [2517, 1351, 4], [3000, 1600, 5], [800, 700, 4], [540, 700, 3]] as const) {
    await sized(page, w, h);
    await expect(shown, `apps on a shelf at ${w}`).toHaveCount(apps);
    await expect(shelf.getByRole("button", { name: "See all 6" })).toBeVisible();
    expect(await sideways(page), `the list at ${w}`).toBe(0);
    cards.push(await width(page, ".x-comm-card > .pic"));
  }
  expect(cards[1]! / cards[0]!).toBeGreaterThan(1.4);
  await sized(page, 1220, 748);
  await shelf.getByRole("button", { name: "See all 6" }).click();
  await expect(community(page).locator(".x-comm-card:visible")).toHaveCount(6);

  // An app's page: the picture grows, and stays whole in the window with its name and the button beside it.
  await community(page).getByRole("button", { name: "Think it through" }).click();
  await card(page, "rehearsal").click();
  const pictures: number[] = [];
  for (const [w, h] of [[1220, 748], [2517, 1351], [800, 700], [540, 700]] as const) {
    await sized(page, w, h);
    expect(await sideways(page), `an app's page at ${w}`).toBe(0);
    pictures.push(await width(page, ".x-comm-big"));
    if (w < 1220) continue;
    const big = (await community(page).locator(".x-comm-big").boundingBox())!;
    const add = (await community(page).getByRole("button", { name: "Review and add" }).boundingBox())!;
    expect(add.x).toBeGreaterThan(big.x + big.width);
    expect(big.y + big.height).toBeLessThan(await page.evaluate(() => window.innerHeight));
  }
  expect(pictures[1]! / pictures[0]!).toBeGreaterThan(1.4);
  expect(pictures[1]).toBeLessThanOrEqual(1600);
});

test("a shelf that shows all of its group has no See all", async () => {
  const { page } = await openCommunity({ agents: 4 });
  const shelf = community(page).locator(".x-comm-shelf", { has: page.getByRole("heading", { name: "Follow my agents" }) });
  await expect(shelf.locator(".x-comm-card:visible")).toHaveCount(3);
  await expect(shelf.getByRole("button", { name: "See all 4" })).toBeVisible();
  await sized(page, 2000, 1100);
  await expect(shelf.locator(".x-comm-card:visible")).toHaveCount(4);
  await expect(shelf.getByRole("button", { name: "See all 4" })).toHaveCount(0);
});
