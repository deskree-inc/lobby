// Adding a microapp in settings (stage 3 Task 64), driven the way a person drives it: real pointer and key events sent
// to the settings view, a folder dropped through Chromium's own drag events, and the system folder dialog replaced
// from the test. Every folder is a temp one: the user data, the shipped microapps (none), the harness settings and the
// folders imported. A stand-in git first on PATH marks it was run, so a refused address is seen to start none.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";

const fixtures = path.join(__dirname, "../fixtures/microapps");
const SETTINGS_URL = "lobby-app://settings/";
const READY = { timeout: 15_000 };
const MARKUP_NAME = "<img src=x onerror=alert(1)>";
const MARKUP_DESCRIPTION = "<b>bold</b><script>window.ran = true</script>";
const REFUSED_ADDRESS = "ssh://git.example.com/team/microapp";

let temps: string[] = [];
let userData: string;
let microapps: string;
let claudeSettings: string;
let bin: string;
let gitRan: string;
let app: ElectronApplication | undefined;
let dialogs: string[] = [];

const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

test.beforeEach(() => {
  userData = temp("lobby-e2e-");
  // No microapp ships in this run, so no imported id is taken.
  microapps = path.join(temp("lobby-e2e-microapps-"), "microapps");
  fs.mkdirSync(microapps);
  claudeSettings = path.join(temp("lobby-e2e-claude-"), "settings.json");
  bin = temp("lobby-e2e-bin-");
  gitRan = path.join(temp("lobby-e2e-git-"), "ran");
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\ntouch ${JSON.stringify(gitRan)}\nexit 1\n`, { mode: 0o755 });
  dialogs = [];
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

// A copy of a fixture in a temp folder, its lobby.json changed by `edit` when given.
function folderOf(fixture: string, edit?: (manifest: Record<string, unknown>) => void): string {
  const dir = path.join(temp("lobby-e2e-import-"), fixture);
  fs.cpSync(path.join(fixtures, fixture), dir, { recursive: true });
  if (edit) {
    const file = path.join(dir, "lobby.json");
    const manifest = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    edit(manifest);
    fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
  }
  return dir;
}

async function launch(): Promise<Page> {
  app = await launchLobby({
    args: ["."],
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      LOBBY_USER_DATA: userData, LOBBY_MICROAPPS_DIR: microapps, LOBBY_CLAUDE_SETTINGS: claudeSettings,
    },
  });
  const page = await app.firstWindow();
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  return page;
}

// The system folder dialog, replaced: it answers with this folder.
async function dialogGives(folder: string): Promise<void> {
  await app!.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as unknown as typeof dialog.showOpenDialog;
  }, folder);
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

const attr = (id: number, selector: string, name: string) =>
  inView<string | null>(id, `document.querySelector(${JSON.stringify(selector)})?.getAttribute(${JSON.stringify(name)}) ?? null`);

// The buttons of the section on screen, by their words.
const buttons = (id: number) => inView<string[]>(id, "[...document.querySelectorAll('.s-content button')].map((b) => b.textContent.trim())");

// The detail line of the row whose label is this.
const detailOf = (id: number, label: string) => inView<string | null>(id, `(() => {
  const r = [...document.querySelectorAll(".s-content .x-set")].find((x) => x.querySelector(".l")?.textContent === ${JSON.stringify(label)});
  return r?.querySelector(".d")?.textContent ?? null;
})()`);

// Home's Add apps menu, clicked with the pointer: it opens settings at #microapps, which is the Add a microapp page.
async function openAdd(page: Page): Promise<{ id: number; settings: Page }> {
  await page.getByRole("button", { name: "Add apps" }).click();
  await page.getByRole("menu", { name: "Add apps" }).getByRole("menuitem", { name: "From a folder…" }).click();
  let id: number | undefined;
  await expect.poll(async () => {
    id = await settingsId();
    if (id === undefined) return "";
    return inView<string>(id, "document.querySelector('.s-content h1')?.textContent ?? ''").catch(() => "");
  }, READY).toBe("Add a microapp");
  const settings = app!.windows().find((p) => !p.isClosed() && p.url().startsWith(SETTINGS_URL))!;
  settings.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  return { id: id!, settings };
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

// A key press, as the keyboard sends it.
async function press(id: number, key: string, modifiers: string[] = []): Promise<void> {
  await app!.evaluate(({ webContents }, [wcId, keyCode, mods]) => {
    const contents = webContents.fromId(wcId as number)!;
    contents.focus();
    const m = mods as ("shift" | "meta")[];
    contents.sendInputEvent({ type: "keyDown", keyCode: keyCode as string, modifiers: m });
    // Enter and printable keys also send the character they type, which is what activates a button or fills a field.
    const ch = keyCode === "Return" ? "\r" : (keyCode as string);
    if (ch.length === 1) contents.sendInputEvent({ type: "char", keyCode: ch, modifiers: m });
    contents.sendInputEvent({ type: "keyUp", keyCode: keyCode as string, modifiers: m });
  }, [id, key, modifiers] as const);
}

async function type(id: number, words: string): Promise<void> {
  for (const ch of words) await press(id, ch);
}

const focusedKey = (id: number) => inView<string>(id, "document.activeElement?.dataset?.key ?? ''");

// Tab until this control has the focus, at most `max` presses.
async function tabTo(id: number, key: string, max = 40): Promise<void> {
  for (let i = 0; i < max && (await focusedKey(id)) !== key; i++) await press(id, "Tab");
  expect(await focusedKey(id)).toBe(key);
}

function readJson(file: string): unknown {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : undefined;
}

const listed = (id: number) => inView<{ id: string; permissions: { key: string; on: boolean }[] }[]>(id,
  "window.lobbySettings.microapps().then((all) => all.map((m) => ({ id: m.id, permissions: m.permissions.map((p) => ({ key: p.key, on: p.on })) })))");

// Nothing of this microapp is installed or granted: no imported folder, no record, no key on, not in the list.
async function nothingOf(id: number, microapp: string): Promise<void> {
  expect(fs.existsSync(path.join(userData, "microapps", microapp))).toBe(false);
  const records = readJson(path.join(userData, "installed.json")) as { id?: string }[] | undefined;
  expect((records ?? []).some((r) => r.id === microapp)).toBe(false);
  const grants = readJson(path.join(userData, "grants.json")) as Record<string, Record<string, boolean>> | undefined;
  expect(Object.values(grants?.[microapp] ?? {})).not.toContain(true);
  expect((await listed(id)).map((m) => m.id)).not.toContain(microapp);
}

test("choosing a fixture folder shows its review and nothing is installed before Add", async () => {
  const folder = folderOf("media-probe");
  const page = await launch();
  await dialogGives(folder);
  const { id } = await openAdd(page);
  expect(await inView(id, "document.querySelector('.s-side .c-row.on').textContent.trim()")).toBe("Microapps");
  expect(await text(id, ".s-content .c-crumbs")).toBe("Microapps/Add a microapp");

  await click(id, '[data-key="add:choose"]');
  await expect.poll(() => text(id, ".s-content h1")).toBe("Media probe");
  expect(await buttons(id)).toContain("Add");
  expect(await text(id, ".s-content .c-crumbs")).toBe("Microapps/Add a microapp/Review");
  expect(await text(id, ".s-content .s-lead")).toBe("1.0.0 · From a folder");
  expect(await text(id, ".s-content .s-asks-head")).toBe("Media probe was written by someone else. It asks for:");
  expect(await text(id, ".s-foot")).toContain("Nothing is granted before you press Add.");
  await nothingOf(id, "media-probe");

  await click(id, '[data-key="review:cancel"]');
  await expect.poll(() => text(id, ".s-content h1")).toBe("Add a microapp");
  await nothingOf(id, "media-probe");
  expect(dialogs).toEqual([]);
});

test("Add with the strong switches left off installs it holding only the normal keys", async () => {
  const folder = folderOf("media-probe");
  const page = await launch();
  await dialogGives(folder);
  const { id } = await openAdd(page);
  await click(id, '[data-key="add:choose"]');
  await expect.poll(() => text(id, ".s-content h1")).toBe("Media probe");

  const normal = ["domain:granted.example.com"];
  const strong = ["camera", "microphone"];
  for (const key of normal) expect(await attr(id, `[data-key="review:switch:${key}"]`, "aria-checked")).toBe("true");
  for (const key of strong) expect(await attr(id, `[data-key="review:switch:${key}"]`, "aria-checked")).toBe("false");
  expect(await inView(id, "[...document.querySelectorAll('.s-content .c-tag')].map((t) => t.textContent)")).toEqual(["Strong", "Strong"]);
  await nothingOf(id, "media-probe");

  await click(id, '[data-key="review:add"]');
  await expect.poll(() => fs.existsSync(path.join(userData, "microapps", "media-probe"))).toBe(true);
  const records = readJson(path.join(userData, "installed.json")) as { id?: string }[];
  expect(records.some((r) => r.id === "media-probe")).toBe(true);
  const added = (await listed(id)).find((m) => m.id === "media-probe");
  expect(added).toBeDefined();
  for (const key of normal) expect(added!.permissions.find((p) => p.key === key)?.on).toBe(true);
  for (const key of strong) expect(added!.permissions.find((p) => p.key === key)?.on).toBe(false);
  const grants = readJson(path.join(userData, "grants.json")) as Record<string, Record<string, boolean>>;
  expect(grants["media-probe"]).toEqual({ "domain:granted.example.com": true, camera: false, microphone: false });

  // Its own settings page.
  await expect.poll(() => text(id, ".s-content .c-crumbs")).toBe("Microapps/Media probe");
  expect(await text(id, ".s-content h1")).toBe("Media probe");
  expect(await buttons(id)).not.toContain("Add");
  expect(await attr(id, '[data-key="switch:media-probe:camera"]', "aria-checked")).toBe("false");
  expect(dialogs).toEqual([]);
});

test("dropping a folder onto settings shows the review", async () => {
  const folder = folderOf("media-probe");
  const page = await launch();
  const { id, settings } = await openAdd(page);
  expect(await text(id, ".s-drop")).toBe("Or drop a folder anywhere on this page");

  // Chromium's own drag events, carrying the folder as the system's drag would: the page sees a File, and only the
  // preload can tell its path.
  const cdp = await app!.context().newCDPSession(settings);
  const data = { items: [], files: [folder], dragOperationsMask: 1 };
  const at = { x: 500, y: 400 };
  await cdp.send("Input.dispatchDragEvent", { type: "dragEnter", ...at, data });
  await cdp.send("Input.dispatchDragEvent", { type: "dragOver", ...at, data });
  await expect.poll(() => inView(id, "document.querySelector('.s-drop').classList.contains('is-over')")).toBe(true);
  expect(await text(id, ".s-drop")).toBe("Drop it to see what it asks for");
  await cdp.send("Input.dispatchDragEvent", { type: "drop", ...at, data });

  await expect.poll(() => text(id, ".s-content h1")).toBe("Media probe");
  expect(await buttons(id)).toContain("Add");
  const from = await detailOf(id, "From");
  expect(fs.realpathSync(from!)).toBe(fs.realpathSync(folder));
  await nothingOf(id, "media-probe");
  expect(dialogs).toEqual([]);
});

test("a refused import shows its reason and has no Add", async () => {
  const folder = folderOf("full-manifest");
  const page = await launch();
  await dialogGives(folder);
  const { id } = await openAdd(page);
  await click(id, '[data-key="add:choose"]');

  await expect.poll(() => text(id, ".s-content h1")).toBe("Full manifest");
  expect(await text(id, ".s-content .c-callout.danger > span")).toBe("Full manifest has a local program, which Lobby cannot run yet.");
  expect(await text(id, ".s-foot")).toContain("Nothing was added.");
  expect(await buttons(id)).toContain("Cancel");
  expect(await buttons(id)).not.toContain("Add");
  await nothingOf(id, "full-manifest");

  await click(id, '[data-key="review:cancel"]');
  await expect.poll(() => text(id, ".s-content h1")).toBe("Add a microapp");
  expect(dialogs).toEqual([]);
});

test("a git address the check refuses shows the reason and starts no git", async () => {
  const page = await launch();
  const { id } = await openAdd(page);
  await click(id, '[data-key="add:url"]');
  await type(id, REFUSED_ADDRESS);
  expect(await inView(id, "document.querySelector('[data-key=\"add:url\"]').value")).toBe(REFUSED_ADDRESS);
  await click(id, '[data-key="add:fetch"]');

  const reason = "A git address must start with https:// and name a repository.";
  const gitError = "document.querySelector('[data-key=\"add:url\"]').closest('.x-set').querySelector('.s-error')?.textContent ?? ''";
  await expect.poll(() => inView(id, gitError)).toBe(reason);
  expect(await inView(id, "document.querySelector('[data-key=\"add:url\"]').classList.contains('is-error')")).toBe(true);
  expect(await text(id, ".s-content h1")).toBe("Add a microapp");
  expect(await buttons(id)).not.toContain("Add");
  // The address stays as typed, to be put right.
  expect(await inView(id, "document.querySelector('[data-key=\"add:url\"]').value")).toBe(REFUSED_ADDRESS);
  expect(fs.existsSync(gitRan)).toBe(false);
  expect(dialogs).toEqual([]);
});

test("a name and description holding markup show as characters", async () => {
  const folder = folderOf("page-only", (m) => {
    m.id = "markup-probe";
    m.name = MARKUP_NAME;
    m.description = MARKUP_DESCRIPTION;
  });
  const page = await launch();
  await dialogGives(folder);
  const { id } = await openAdd(page);
  await click(id, '[data-key="add:choose"]');

  await expect.poll(() => text(id, ".s-content h1")).toBe(MARKUP_NAME);
  expect(await detailOf(id, "Description")).toBe(MARKUP_DESCRIPTION);
  expect(await text(id, ".s-content .s-asks-head")).toBe(`${MARKUP_NAME} was written by someone else. It asks for:`);
  expect(await inView(id, "document.querySelectorAll('.s-content img, .s-content b, .s-content script').length")).toBe(0);
  expect(await inView(id, "typeof window.ran")).toBe("undefined");
  expect(dialogs).toEqual([]);
});

test("every control is reachable and operable from the keyboard", async () => {
  const folder = folderOf("media-probe");
  const page = await launch();
  await dialogGives(folder);
  const { id } = await openAdd(page);

  // The Add page's controls, in turn.
  await tabTo(id, "crumb:microapps");
  const order: string[] = [];
  for (let i = 0; i < 4; i++) {
    await press(id, "Tab");
    order.push(await focusedKey(id));
  }
  expect(order).toEqual(["add:choose", "add:url", "add:subfolder", "add:fetch"]);
  for (const key of ["add:subfolder", "add:url", "add:choose"]) {
    await press(id, "Tab", ["shift"]);
    expect(await focusedKey(id)).toBe(key);
  }
  await press(id, "Return");
  await expect.poll(() => text(id, ".s-content h1")).toBe("Media probe");

  // Every switch names its permission.
  expect(await inView(id, "[...document.querySelectorAll('.s-content [role=switch]')].map((s) => s.getAttribute('aria-label'))"))
    .toEqual(["Use the camera, and it can send what it captures to other machines",
      "Use the microphone, and it can send what it captures to other machines", "Connect to granted.example.com"]);

  // Space turns a normal ask off; Space again puts it back on.
  const normal = "review:switch:domain:granted.example.com";
  await tabTo(id, normal);
  await press(id, " ");
  await expect.poll(() => attr(id, `[data-key="${normal}"]`, "aria-checked")).toBe("false");
  expect(await focusedKey(id)).toBe(normal);
  await press(id, " ");
  await expect.poll(() => attr(id, `[data-key="${normal}"]`, "aria-checked")).toBe("true");

  await tabTo(id, "review:cancel");
  await press(id, "Tab");
  expect(await focusedKey(id)).toBe("review:add");
  await press(id, "Return");
  await expect.poll(() => fs.existsSync(path.join(userData, "microapps", "media-probe"))).toBe(true);
  await expect.poll(async () => (await listed(id)).find((m) => m.id === "media-probe")?.permissions).toEqual([
    { key: "camera", on: false }, { key: "microphone", on: false }, { key: "domain:granted.example.com", on: true },
  ]);
  expect(dialogs).toEqual([]);
});
