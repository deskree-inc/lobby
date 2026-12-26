import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";
import { SHOWN } from "./settings-shown";

// The "Add a microapp" dialog in settings (stage 3 plan Task 64), driven with real pointer and key events sent to the
// settings view. Every launch gets temp folders of its own: the profile, a Claude Code settings path that does not
// exist, temp copies of the fixtures it imports, and a folder first on PATH whose stand-in `git` only leaves a marker
// and fails, so the real program is never found. The shipped microapps are loaded. The system's folder dialog is
// replaced from here to give a fixture's copy. Nothing here reads or writes a real file.
const shipped = path.join(__dirname, "../../../../microapps");
const fixtures = path.join(__dirname, "../fixtures/microapps");
const SETTINGS_URL = "lobby-app://settings/";
const LOADED = { timeout: 15_000 }; // the first state() can spend up to 5 s looking up the claude program
const MARKUP = "<img src=x onerror=alert(1)>";
const LOCAL_PROGRAM = "This app needs a local program, which Lobby can't run yet.";
const REFUSED_URL = "https://localhost/someone/sketch";
const REFUSED_WHY = "Use a public address, not localhost or an IP address.";
const PORT_URL = "https://example.com:8443/someone/sketch";
const PORT_WHY = "Take the port out of the address.";
const MEDIA_KEYS = ["camera", "microphone", "domain:granted.example.com"];
// The add dialog; the confirm dialog shares its class.
const ADD = "dialog.s-dialog:not(.s-confirm)";

let temps: string[] = [];
let userData: string;
let claudeSettings: string;
let bin: string;
let marker: string;
let app: ElectronApplication | undefined;

const temp = (prefix: string) => {
  // The real path: it is the path the page and the main process see.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
};

test.beforeEach(() => {
  userData = temp("lobby-e2e-");
  claudeSettings = path.join(temp("lobby-e2e-claude-"), "settings.json");
  bin = temp("lobby-e2e-bin-");
  marker = path.join(temp("lobby-e2e-git-"), "git-ran");
  // Started at all, it leaves the marker and fails.
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho started > "${marker}"\nexit 1\n`, { mode: 0o755 });
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  // Removed only after the app has exited: Chromium writes the profile during its own shutdown.
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

// A temp copy of a fixture, in a folder named for the id it will have; `change` edits its lobby.json.
function copyOf(fixture: string, id = fixture, change: (manifest: Record<string, unknown>) => Record<string, unknown> = (m) => m): string {
  const dir = path.join(temp("lobby-e2e-import-"), id);
  fs.cpSync(path.join(fixtures, fixture), dir, { recursive: true });
  const file = path.join(dir, "lobby.json");
  fs.writeFileSync(file, JSON.stringify(change(JSON.parse(fs.readFileSync(file, "utf8")))));
  return dir;
}

// The system's folder dialog gives this folder, as if the person had chosen it.
async function chooses(folder: string): Promise<void> {
  await app!.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as unknown as typeof dialog.showOpenDialog;
  }, folder);
}

async function launch(): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      LOBBY_USER_DATA: userData,
      // Community's download (ADR 0080): this file, once clonesFrom has written it; until then, a failed download.
      LOBBY_TEST_COMMUNITY_ARCHIVE: path.join(bin, "community.tar.gz"),
      LOBBY_MICROAPPS_DIR: shipped,
      LOBBY_CLAUDE_SETTINGS: claudeSettings,
    },
  });
  return app.firstWindow();
}

const settingsId = () => app!.evaluate(({ webContents }, url) =>
  webContents.getAllWebContents().find((w) => w.getURL().startsWith(url))?.id, SETTINGS_URL);

const inView = <T>(id: number, code: string): Promise<T> => app!.evaluate(({ webContents }, [wcId, js]) => {
  const contents = webContents.fromId(wcId as number);
  if (!contents) throw new Error("the settings view is gone");
  return contents.executeJavaScript(js as string);
}, [id, code] as const) as Promise<T>;

const text = (id: number, selector: string) =>
  inView<string>(id, `document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`);
const has = (id: number, selector: string) => inView<boolean>(id, `!!document.querySelector(${JSON.stringify(selector)})`);
const step = (id: number) => inView<string | null>(id, `document.querySelector(${JSON.stringify(ADD)})?.dataset.step ?? null`);
const dialogOpen = (id: number) => has(id, `${ADD}[open]`);
const checked = (id: number, key: string) =>
  inView<string | null>(id, `document.querySelector('[data-key="add:switch:${key}"]')?.getAttribute("aria-checked") ?? null`);

type Listed = { id: string; name: string; permissions: { key: string; on: boolean }[] };
const listed = (id: number) => inView<Listed[]>(id, "window.lobbySettings.microapps()");
const ids = async (id: number) => (await listed(id)).map((m) => m.id);

// The view is ready once it is on screen with its first section drawn: a click before then is lost.
async function ready(): Promise<number> {
  let id: number | undefined;
  await expect.poll(async () => {
    id = await settingsId();
    if (id === undefined) return false;
    return inView<boolean>(id, SHOWN).catch(() => false);
  }, LOADED).toBe(true);
  return id!;
}

// The gear on the board, clicked with the pointer.
async function openFromGear(page: Page): Promise<number> {
  await page.locator("button.settings").click();
  return ready();
}

// A real click: the pointer moves to the middle of the element, presses and lets go.
async function click(id: number, selector: string): Promise<void> {
  const at = await inView<{ x: number; y: number } | null>(id, `(() => {
    const e = document.querySelector(${JSON.stringify(selector)});
    if (!e) return null;
    e.scrollIntoView({ block: "center" });
    const b = e.getBoundingClientRect();
    return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
  })()`);
  if (at === null) throw new Error(`nothing on the page matches ${selector}`);
  await app!.evaluate(({ webContents }, [wcId, x, y]) => {
    const contents = webContents.fromId(wcId as number)!;
    contents.sendInputEvent({ type: "mouseMove", x: x as number, y: y as number });
    contents.sendInputEvent({ type: "mouseDown", x: x as number, y: y as number, button: "left", clickCount: 1 });
    contents.sendInputEvent({ type: "mouseUp", x: x as number, y: y as number, button: "left", clickCount: 1 });
  }, [id, at.x, at.y] as const);
}

// A key press, as the keyboard sends it, straight to the view: focusing the view would make Lobby the active app.
async function press(id: number, key: string, modifiers: string[] = []): Promise<void> {
  await app!.evaluate(({ webContents }, [wcId, keyCode, mods]) => {
    const contents = webContents.fromId(wcId as number)!;
    const m = mods as ("shift" | "meta")[];
    contents.sendInputEvent({ type: "keyDown", keyCode: keyCode as string, modifiers: m });
    // Enter and printable keys also send the character they type, which is what activates a button or fills a field.
    const ch = keyCode === "Return" ? "\r" : (keyCode as string);
    if (ch.length === 1) contents.sendInputEvent({ type: "char", keyCode: ch, modifiers: m });
    contents.sendInputEvent({ type: "keyUp", keyCode: keyCode as string, modifiers: m });
  }, [id, key, modifiers] as const);
}

async function type(id: number, words: string): Promise<void> {
  // One character at a time, each a key the keyboard sends.
  for (const ch of words) await press(id, ch);
}

const focusedKey = (id: number) => inView<string>(id,
  `document.activeElement?.dataset?.key ?? document.activeElement?.className ?? ""`);

// Tab until the control is focused, at most 20 times: the test pins that it can be reached, not the order.
async function tabTo(id: number, key: string): Promise<void> {
  for (let i = 0; i < 20 && (await focusedKey(id)) !== key; i++) await press(id, "Tab");
  expect(await focusedKey(id)).toBe(key);
}

// Settings on its Microapps section, from the gear and the sidebar.
async function toMicroapps(page: Page): Promise<number> {
  const id = await openFromGear(page);
  await click(id, '[data-key="side:microapps"]');
  await expect.poll(() => text(id, ".s-content h1")).toBe("Microapps");
  return id;
}

// The folder step, then Choose folder…, which the replaced dialog answers with `folder`.
async function chooseFolder(id: number, folder: string): Promise<void> {
  await chooses(folder);
  await click(id, '[data-key="add:folder"]');
  await expect.poll(() => step(id)).toBe("folder");
  await click(id, '[data-key="add:choose"]');
}

async function reviewOf(id: number, name: string): Promise<void> {
  await expect.poll(() => step(id), LOADED).toBe("review");
  expect(await text(id, "#s-dialog-title")).toBe(name);
}

const installed = (appId: string) => fs.existsSync(path.join(userData, "microapps", appId));
function granted(appId: string): boolean {
  const file = path.join(userData, "grants.json");
  return fs.existsSync(file) && fs.readFileSync(file, "utf8").includes(JSON.stringify(appId));
}

test("choosing a fixture folder shows its review and nothing is installed before Add", async () => {
  const folder = copyOf("media-probe");
  const id = await toMicroapps(await launch());
  await chooseFolder(id, folder);
  await reviewOf(id, "Media probe");
  for (const key of MEDIA_KEYS) expect(await has(id, `[data-key="add:switch:${key}"][role="switch"]`)).toBe(true);
  expect(await inView(id, `document.querySelectorAll('${ADD} [data-key^="add:switch:"]').length`)).toBe(MEDIA_KEYS.length);

  expect(await ids(id)).not.toContain("media-probe");
  expect(installed("media-probe")).toBe(false);
  expect(granted("media-probe")).toBe(false);

  await click(id, '[data-key="add:cancel"]');
  await expect.poll(() => dialogOpen(id)).toBe(false);
  expect(await ids(id)).not.toContain("media-probe");
  expect(installed("media-probe")).toBe(false);
});

test("Add with the strong switches left off installs it holding only the normal keys", async () => {
  const folder = copyOf("media-probe");
  const id = await toMicroapps(await launch());
  await chooseFolder(id, folder);
  await reviewOf(id, "Media probe");
  expect(await checked(id, "camera")).toBe("false");
  expect(await checked(id, "microphone")).toBe("false");
  expect(await checked(id, "domain:granted.example.com")).toBe("true");

  await click(id, '[data-key="add:approve"]');
  await expect.poll(() => dialogOpen(id), LOADED).toBe(false);
  await expect.poll(() => text(id, ".s-content h1")).toBe("Media probe");
  const added = (await listed(id)).find((m) => m.id === "media-probe");
  expect(added?.permissions.map(({ key, on }) => ({ key, on }))).toEqual([
    { key: "camera", on: false },
    { key: "microphone", on: false },
    { key: "domain:granted.example.com", on: true },
  ]);
  expect(fs.existsSync(path.join(userData, "microapps", "media-probe", "lobby.json"))).toBe(true);
});

test("dropping a folder onto settings shows the review", async () => {
  const folder = copyOf("media-probe");
  const id = await toMicroapps(await launch());
  await click(id, '[data-key="add:folder"]');
  await expect.poll(() => step(id)).toBe("folder");
  const at = await inView<{ x: number; y: number }>(id, `(() => {
    const b = document.querySelector('[data-key="add:drop"]').getBoundingClientRect();
    return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
  })()`);
  // A real drag of the folder from outside the page, through Chromium's DevTools protocol: the page gets a File whose
  // path the preload can read, as it does from Finder.
  await app!.evaluate(async ({ webContents }, [wcId, x, y, f]) => {
    const contents = webContents.fromId(wcId as number)!;
    contents.debugger.attach("1.3");
    try {
      const data = { items: [], files: [f as string], dragOperationsMask: 1 };
      for (const type of ["dragEnter", "dragOver", "drop"]) {
        await contents.debugger.sendCommand("Input.dispatchDragEvent", { type, x, y, data });
      }
    } finally {
      contents.debugger.detach();
    }
  }, [id, at.x, at.y, folder] as const);
  await reviewOf(id, "Media probe");
  expect(await inView(id, "document.body.textContent.includes('Lobby could not tell where that folder is.')")).toBe(false);
});

test("a refused import shows its reason and has no Add", async () => {
  const folder = copyOf("full-manifest");
  const id = await toMicroapps(await launch());
  await chooseFolder(id, folder);
  await expect.poll(() => text(id, 'span.s-drop-err[role="alert"]'), LOADED).toBe(LOCAL_PROGRAM);
  expect(await step(id)).toBe("folder");
  expect(await has(id, '[data-key="add:approve"]')).toBe(false);
  expect(await ids(id)).not.toContain("full-manifest");
});

test("a git address the check refuses shows the reason and starts no git", async () => {
  const id = await toMicroapps(await launch());
  await click(id, '[data-key="add:git"]');
  await expect.poll(() => step(id)).toBe("git");
  await click(id, '[data-key="add:url"]');
  await type(id, PORT_URL);
  expect(await inView(id, `document.querySelector('[data-key="add:url"]').value`)).toBe(PORT_URL);
  await click(id, '[data-key="add:fetch"]');
  await expect.poll(() => text(id, "#s-add-url ~ .s-add-err"), LOADED).toBe(PORT_WHY);
  expect(await step(id)).toBe("git");
  expect(fs.existsSync(marker)).toBe(false);

  // With a subfolder too: the address is checked first, so the reason is still the address's.
  await click(id, '[data-key="add:sub"]');
  await type(id, "apps/sketch");
  expect(await inView(id, `document.querySelector('[data-key="add:sub"]').value`)).toBe("apps/sketch");
  // Typing took the old reason away, so the one that comes back is this fetch's.
  expect(await has(id, ".s-add-err")).toBe(false);
  await click(id, '[data-key="add:fetch"]');
  await expect.poll(() => text(id, "#s-add-url ~ .s-add-err"), LOADED).toBe(PORT_WHY);
  expect(await has(id, "#s-add-sub ~ .s-add-err")).toBe(false);
  expect(await step(id)).toBe("git");
  expect(fs.existsSync(marker)).toBe(false);
});

test("a name and words holding markup show as characters in the review", async () => {
  const folder = copyOf("media-probe", "markup-probe", (m) => ({
    ...m, id: "markup-probe", name: MARKUP, description: MARKUP, folders: [{ purpose: MARKUP, write: false }],
  }));
  const id = await toMicroapps(await launch());
  await chooseFolder(id, folder);
  await expect.poll(() => step(id), LOADED).toBe("review");
  expect(await text(id, "#s-dialog-title")).toBe(MARKUP);
  expect(await inView<string>(id, `document.querySelector('[data-key="add:switch:folder:0"]').closest(".x-set").textContent`))
    .toContain(`You pick which one, for ${MARKUP}.`);
  expect(await inView(id, `document.querySelectorAll('${ADD} img').length`)).toBe(0);
  expect(await inView(id, "document.querySelectorAll('img').length")).toBe(0);
});

test("every step of the add dialog is reachable and operable from the keyboard, and Escape closes it", async () => {
  test.setTimeout(90_000);
  const folder = copyOf("media-probe");
  const page = await launch();
  await chooses(folder);
  const id = await openFromGear(page);
  await inView(id, "document.activeElement?.blur(); true");

  // The Microapps section from the sidebar, then From a folder.
  await tabTo(id, "side:microapps");
  await press(id, "Return");
  await expect.poll(() => text(id, ".s-content h1")).toBe("Microapps");
  await tabTo(id, "add:folder");
  await press(id, "Return");
  await expect.poll(() => step(id)).toBe("folder");
  expect(await focusedKey(id)).toBe("add:choose");
  await press(id, "Return");
  await reviewOf(id, "Media probe");

  // A switch flipped with Space keeps the focus; Esc throws the review away and settings stays.
  await tabTo(id, "add:switch:camera");
  await press(id, " ");
  await expect.poll(() => checked(id, "camera")).toBe("true");
  expect(await focusedKey(id)).toBe("add:switch:camera");
  await press(id, "Escape");
  await expect.poll(() => dialogOpen(id)).toBe(false);
  expect(await settingsId()).toBe(id);
  expect(await ids(id)).not.toContain("media-probe");

  // Again, and this time Add.
  await tabTo(id, "add:folder");
  await press(id, "Return");
  await expect.poll(() => step(id)).toBe("folder");
  expect(await focusedKey(id)).toBe("add:choose");
  await press(id, "Return");
  await reviewOf(id, "Media probe");
  await tabTo(id, "add:approve");
  await press(id, "Return");
  await expect.poll(() => text(id, ".s-content h1"), LOADED).toBe("Media probe");
  expect(await ids(id)).toContain("media-probe");

  // The git step: the address, the subfolder and Fetch, each from the keyboard.
  await tabTo(id, "side:microapps");
  await press(id, "Return");
  await expect.poll(() => text(id, ".s-content h1")).toBe("Microapps");
  await tabTo(id, "add:git");
  await press(id, "Return");
  await expect.poll(() => step(id)).toBe("git");
  expect(await focusedKey(id)).toBe("add:url");
  await type(id, REFUSED_URL);
  expect(await inView(id, `document.querySelector('[data-key="add:url"]').value`)).toBe(REFUSED_URL);
  await tabTo(id, "add:sub");
  await type(id, "apps/sketch");
  expect(await inView(id, `document.querySelector('[data-key="add:sub"]').value`)).toBe("apps/sketch");
  await tabTo(id, "add:fetch");
  await press(id, "Return");
  await expect.poll(() => text(id, "#s-add-url ~ .s-add-err"), LOADED).toBe(REFUSED_WHY);
  expect(fs.existsSync(marker)).toBe(false);

  // Esc closes the dialog, and settings stays open.
  await press(id, "Escape");
  await expect.poll(() => dialogOpen(id)).toBe(false);
  expect(await settingsId()).toBe(id);
});

// ---- Community apps (ADR 0057) ----

test("Community apps among the ways to add opens the board's Community tab and closes settings", async () => {
  const page = await launch();
  const id = await openFromGear(page);
  await click(id, '[data-key="side:microapps"]');
  await expect.poll(() => text(id, ".s-content h1")).toBe("Microapps");
  // Four ways, and no With your agent.
  expect(await inView<string[]>(id, `[...document.querySelectorAll(".s-way .t")].map((t) => t.textContent)`))
    .toEqual(["From a folder", "From git", "Claude artifact", "Community apps"]);
  await click(id, '[data-key="add:community"]');
  await expect(page.locator(".x-commtab")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".x-community h1")).toHaveText("What would you like to do?");
  await expect.poll(settingsId).toBeUndefined();
});

// Lobby's public repository as `repo`: the archive GitHub would serve of it, made by `git archive` from a commit of
// the folder, which Lobby downloads (after a second) in place of GitHub's (ADR 0080).
function clonesFrom(repo: string): void {
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Lobby", "-c", "user.email=lobby", "-C", repo, ...args]);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "community");
  git("archive", "--format=tar.gz", "--prefix=deskree-inc-lobby-microapps-0000000/", "-o", path.join(bin, "community.tar.gz"), "HEAD");
}

test("Review and add on a Community app's page opens its review straight away, fetching; Back and Add app go back to its page; settings' bar shows the Community tab and its Home shows Home", async () => {
  test.setTimeout(90_000);
  // Lobby's public repository, as a folder: a list of one app.
  const repo = temp("lobby-e2e-community-");
  fs.cpSync(path.join(fixtures, "page-only"), path.join(repo, "page-only"), { recursive: true });
  fs.writeFileSync(path.join(repo, "catalog.json"), JSON.stringify({ microapps: [{ path: "page-only" }] }));
  clonesFrom(repo);
  const page = await launch();
  await page.getByRole("button", { name: "Add apps" }).click();
  await page.getByRole("menu", { name: "Add apps" }).getByRole("menuitem", { name: "Community apps" }).click();
  await page.locator('.x-comm-card[data-id="page-only"]').click(LOADED);
  const install = page.getByRole("button", { name: "Review and add" });

  // The review at once, with the list's name and the fetch under it; never the git form.
  await install.click();
  let id = await ready();
  await expect.poll(() => step(id)).toBe("community");
  expect(await text(id, "#s-dialog-title")).toBe("Page only");
  expect(await text(id, ".s-review-wait")).toBe("Fetching Page only…");
  await reviewOf(id, "Page only");

  // Back: settings closes over the app's page.
  await click(id, '[data-key="add:back"]');
  await expect.poll(settingsId).toBeUndefined();
  await expect(page.locator(".x-commtab")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".x-community h1")).toHaveText("Page only");

  // Add app: the same page, now Added with Open, and settings closed.
  await install.click();
  id = await ready();
  await reviewOf(id, "Page only");
  await click(id, '[data-key="add:approve"]');
  await expect.poll(settingsId, LOADED).toBeUndefined();
  expect(installed("page-only")).toBe(true);
  await expect(page.locator(".x-commtab")).toHaveAttribute("aria-selected", "true", LOADED);
  await expect(page.locator(".x-community h1")).toHaveText("Page only");
  await expect(page.locator(".x-community .s-lead")).toContainText("Added");
  await expect(page.locator(".x-community").getByRole("button", { name: "Open" })).toBeVisible();

  // The board has reloaded since; back on the list, the keyboard is on the app all the same.
  await page.locator(".x-community").getByRole("button", { name: "Community", exact: true }).click();
  await expect(page.locator('.x-comm-card[data-id="page-only"]')).toBeFocused();
  await page.locator('.x-comm-card[data-id="page-only"]').click();

  // Settings' bar shows the Community tab; its Home shows Home, with Community still open behind it.
  id = await openFromGear(page);
  await expect.poll(() => has(id, ".x-commtab")).toBe(true);
  await click(id, ".c-tab.home");
  await expect.poll(settingsId).toBeUndefined();
  await expect(page.locator(".c-tab.home")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".x-commtab")).toHaveAttribute("aria-selected", "false");

  // Its Community tab brings Community back where it was.
  id = await openFromGear(page);
  await expect.poll(() => has(id, ".x-commtab")).toBe(true);
  await click(id, ".x-commtab");
  await expect.poll(settingsId).toBeUndefined();
  await expect(page.locator(".x-commtab")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".x-community h1")).toHaveText("Page only");
});

test("Update all on the Microapps page updates each Community app that asks for nothing new, leaves one that asks for more to its own review, and goes on when settings closes", async () => {
  test.setTimeout(90_000);
  // Two apps installed from Lobby's public repository at 1.0.0.
  const record = (id: string) => {
    const dir = path.join(userData, "microapps", id);
    fs.cpSync(path.join(fixtures, id), dir, { recursive: true });
    const file = path.join(dir, "lobby.json");
    return { id, version: "1.0.0", approvedAt: 1, manifestDigest: createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
      source: { kind: "git", url: "https://github.com/deskree-inc/lobby-microapps", subfolder: id, commit: "f".repeat(40) } };
  };
  fs.mkdirSync(path.join(userData, "microapps"), { recursive: true });
  fs.writeFileSync(path.join(userData, "installed.json"), JSON.stringify([record("page-only"), record("widget-only")]));
  fs.writeFileSync(path.join(userData, "grants.json"), JSON.stringify({ "page-only": { sessions: true } }));
  // The repository now has 1.1.0 of each: Page only asks for nothing new, Widget only asks for sessions.
  const repo = temp("lobby-e2e-community-");
  for (const [id, permissions] of [["page-only", ["sessions"]], ["widget-only", ["sessions"]]] as const) {
    fs.cpSync(path.join(fixtures, id), path.join(repo, id), { recursive: true });
    const file = path.join(repo, id, "lobby.json");
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), version: "1.1.0", permissions }));
  }
  fs.writeFileSync(path.join(repo, "catalog.json"), JSON.stringify({ microapps: [{ path: "page-only" }, { path: "widget-only" }] }));
  clonesFrom(repo);

  // The Community tab reads the list, which tells Lobby both have an update.
  const page = await launch();
  await page.getByRole("button", { name: "Add apps" }).click();
  await page.getByRole("menu", { name: "Add apps" }).getByRole("menuitem", { name: "Community apps" }).click();
  await expect(page.locator('.x-comm-card[data-id="page-only"]')).toBeVisible(LOADED);

  const id = await openFromGear(page);
  await click(id, '[data-key="side:microapps"]');
  await expect.poll(() => text(id, '[data-key="update-all"]'), LOADED).toBe("Update all");
  expect(await inView(id, `document.querySelector('[data-key="update-all"]').closest('.x-set').textContent`)).toContain("2 apps have an update on Community");

  // Update all, then leave settings at once, while the first clone (a second long) runs: it goes on without the page.
  await click(id, '[data-key="update-all"]');
  await expect.poll(() => inView(id, `document.querySelector('[data-key="update-all"]').closest('.x-set').textContent`), LOADED)
    .toContain("Updating Page only");
  await click(id, ".c-tab.home");
  await expect.poll(settingsId).toBeUndefined();
  await expect.poll(() => JSON.parse(fs.readFileSync(path.join(userData, "installed.json"), "utf8"))
    .find((r: { id: string }) => r.id === "page-only").version, LOADED).toBe("1.1.0");

  // Back on the page, it says what it did.
  const again = await openFromGear(page);
  await click(again, '[data-key="side:microapps"]');
  await expect.poll(() => inView(again, `document.querySelector('[data-key="update-all"]')?.closest('.x-set').textContent ?? ""`), LOADED)
    .toContain("Updated Page only. Widget only asks for new permissions, so it needs your review below.");
  const versions = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(userData, "installed.json"), "utf8")).map((r: { id: string; version: string }) => [r.id, r.version]));
  expect(versions).toEqual({ "page-only": "1.1.0", "widget-only": "1.0.0" });
  expect(JSON.parse(fs.readFileSync(path.join(userData, "grants.json"), "utf8"))["page-only"].sessions).toBe(true);
  // Only Widget only is left, in a row of its own that says why, and nothing was left staged. Update all has nothing
  // left it can do.
  expect(await inView(again, `document.querySelector('[data-key="update-all"]').closest('.x-set').textContent`)).toContain("1 update needs your review");
  expect(await inView(again, `document.querySelector('[data-key="update-all"]').disabled`)).toBe(true);
  expect(await inView(again, `document.querySelector('[data-key="review-update:widget-only"]').closest('.x-set').textContent`)).toContain("Asks for new permissions");
  expect(fs.readdirSync(path.join(userData, "staging")).filter((n) => !n.startsWith("."))).toEqual([]);

  // Its Review opens that app's update review, with the new permission.
  await click(again, '[data-key="review-update:widget-only"]');
  await expect.poll(() => has(again, '[data-key="confirm-update:widget-only"]'), LOADED).toBe(true);
  expect(await has(again, '[data-key="ask:widget-only:sessions"]')).toBe(true);
});
