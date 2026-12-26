import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { launchLobby } from "./launch-lobby";
import { SHOWN } from "./settings-shown";

// A Claude artifact added from Settings and used (ADR 0087): the fixture is a page as claude.ai gives it, all inline
// script and style, which a microapp's policy refuses. What it shows here is what artifact-runtime.js gives back. The
// profile, the Claude Code settings path and the .html file are temp ones, and the system's file dialog is replaced.
const FIXTURE = path.join(__dirname, "../fixtures/artifacts/release-day.html");
const SETTINGS_URL = "lobby-app://settings/";
const SITE = "lobby-app://m-artifact-release-day/";
const LOADED = { timeout: 15_000 };

let temps: string[] = [];
let app: ElectronApplication | undefined;
const temp = (prefix: string) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
};

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
  temps = [];
});

// Runs code in the page of the app's web contents whose address starts with `url`, or gives undefined with none.
const inPage = <T>(url: string, code: string) => app!.evaluate(({ webContents }, [start, js]) =>
  webContents.getAllWebContents().find((w) => w.getURL().startsWith(start!))?.executeJavaScript(js!), [url, code]) as Promise<T | undefined>;
const inSettings = <T>(code: string) => inPage<T>(SETTINGS_URL, code);
const inArtifact = <T>(code: string) => inPage<T>(SITE, code);
const press = (key: string) => inSettings(`document.querySelector('[data-key="${key}"]').click()`);

// A `claude` first on PATH that runs the stand-in program, so the real one is never found.
function fakeClaude(): Record<string, string> {
  const bin = temp("lobby-e2e-bin-");
  const fake = path.join(__dirname, "../fakes/fake-claude.mjs");
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 });
  return { PATH: `${bin}:${process.env.PATH ?? ""}`, FAKE_SCENARIO: "allow-flow" };
}

async function launch(userData: string): Promise<Page> {
  app = await launchLobby({ args: ["."], env: { ...process.env, ...fakeClaude(), LOBBY_USER_DATA: userData,
    LOBBY_CLAUDE_SETTINGS: path.join(temp("lobby-e2e-claude-"), "settings.json") } });
  return app.firstWindow();
}
const open = async (page: Page) => {
  await page.waitForFunction(() => "lobbyBoard" in window);
  await page.evaluate(() => (window as unknown as { lobbyBoard: { run(n: string, a: unknown): Promise<unknown> } }).lobbyBoard
    .run("open_microapp", { id: "artifact-release-day" }));
  await expect.poll(() => inArtifact("document.querySelectorAll('#list li').length"), LOADED).toBeGreaterThan(0);
};
const left = () => inArtifact<string>("document.getElementById('left').textContent");

async function addArtifact(page: Page, file: string): Promise<void> {
  await app!.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as unknown as typeof dialog.showOpenDialog;
  }, file);
  await openArtifactStep(page);
  await press("add:choose");
}

async function paste(url: string): Promise<void> {
  await inSettings(`{ const i = document.querySelector('[data-key="add:url"]'); i.value = ${JSON.stringify(url)}; i.dispatchEvent(new Event("input")); }`);
  await press("add:fetch");
}

async function openArtifactStep(page: Page): Promise<void> {
  await page.locator("button.settings").click();
  await expect.poll(() => inSettings(SHOWN).catch(() => false), LOADED).toBe(true);
  await press("side:microapps");
  await press("add:artifact");
  await expect.poll(() => inSettings("document.querySelector('#s-dialog-title')?.textContent")).toBe("Add a Claude artifact");
}

test("an artifact's .html file becomes a microapp that looks, works and remembers as the page did", async () => {
  test.setTimeout(90_000);
  const userData = temp("lobby-e2e-");
  const file = path.join(temp("lobby-e2e-artifact-"), "release-day.html");
  fs.copyFileSync(FIXTURE, file);

  let page = await launch(userData);
  await addArtifact(page, file);
  await expect.poll(() => inSettings("document.querySelector('#s-dialog-title')?.textContent"), LOADED).toBe("Release day");
  expect(fs.existsSync(path.join(userData, "microapps", "artifact-release-day"))).toBe(false);
  await press("add:approve");
  await expect.poll(() => fs.existsSync(path.join(userData, "microapps", "artifact-release-day", "lobby.json")), LOADED).toBe(true);
  await expect.poll(() => inSettings("document.querySelector('dialog.s-dialog[open]') === null"), LOADED).toBe(true);

  await open(page);
  // Its stylesheet, a style attribute written by script, and a <style> added by script.
  expect(await inArtifact("getComputedStyle(document.querySelector('header')).backgroundColor")).toBe("rgb(0, 70, 60)");
  expect(await inArtifact("getComputedStyle(document.querySelector('#list b')).backgroundColor")).toBe("rgb(42, 168, 118)");
  expect(await inArtifact("getComputedStyle(document.getElementById('note')).color")).toBe("rgb(1, 2, 3)");
  expect(await left()).toBe("2 of 3 steps left");

  // A handler in the page, and one written by script that calls a `const` with two arguments.
  await inArtifact("document.getElementById('tab-open').click()");
  expect(await inArtifact("document.querySelectorAll('#list li').length")).toBe(2);
  await inArtifact("document.querySelector('[data-id=\"2\"]').click()");
  expect(await left()).toBe("1 of 3 steps left");
  expect(await inArtifact("document.title")).toBe("Step 2");

  // A form: an empty required field stops it, a filled one submits once.
  await inArtifact("document.getElementById('go').click()");
  expect(await left()).toBe("1 of 3 steps left");
  await inArtifact("document.getElementById('what').value = 'Tell support'; document.getElementById('go').click()");
  expect(await left()).toBe("2 of 4 steps left");
  expect(await inArtifact("document.getElementById('ask').hidden")).toBe(false);

  // Its question to Claude is answered by the person's agent, here the stand-in.
  await inArtifact("document.getElementById('ask').click()");
  await expect.poll(() => inArtifact("document.getElementById('note').textContent"), LOADED).toBe("<scrubbed>");

  // What it kept in localStorage is there after Lobby starts again.
  await expect.poll(() => fs.readdirSync(path.join(userData, "microapp-data"), { recursive: true }).length, LOADED).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  await app!.close();
  page = await launch(userData);
  await open(page);
  expect(await left()).toBe("2 of 4 steps left");
});

test("the same artifact again is an update, and a file that is not one says why", async () => {
  const userData = temp("lobby-e2e-");
  const dir = temp("lobby-e2e-artifact-");
  const react = path.join(dir, "app.jsx");
  fs.writeFileSync(react, "export default () => null");
  const page = await launch(userData);
  await addArtifact(page, react);
  await expect.poll(() => inSettings<string>("document.querySelector('.s-drop-err')?.textContent"), LOADED).toContain("React code");

  const again = async (html: string, name: string) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, html);
    await app!.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as unknown as typeof dialog.showOpenDialog;
    }, file);
    await press("add:choose");
  };
  const html = fs.readFileSync(FIXTURE, "utf8");
  await again(html, "one.html");
  await expect.poll(() => inSettings("document.querySelector('[data-key=\"add:approve\"]')?.textContent"), LOADED).toBe("Add app");
  await press("add:approve");
  await expect.poll(() => inSettings("document.querySelector('dialog.s-dialog[open]') === null"), LOADED).toBe(true);
  await press("side:microapps");
  await press("add:artifact");
  await again(html, "two.html");
  await expect.poll(() => inSettings("document.querySelector('.s-drop-err')?.textContent"), LOADED).toBe("This app is already added.");
  await again(html.replace("steps left", "still to do"), "three.html");
  await expect.poll(() => inSettings("document.querySelector('[data-key=\"add:approve\"]')?.textContent"), LOADED).toBe("Update app");
});

test("a private artifact's link opens Claude Code to save the page, and what it saves becomes the app", async () => {
  test.setTimeout(60_000);
  const userData = temp("lobby-e2e-");
  const page = await launch(userData);
  // No program is opened: the link Lobby would open is kept, and this test saves the page as Claude Code would.
  await app!.evaluate(({ app: electron, shell }) => {
    electron.getApplicationNameForProtocol = () => "Claude Code URL Handler";
    shell.openPath = async () => "not opened";
    shell.openExternal = async (link: string) => { (globalThis as { opened?: string }).opened = link; };
  });
  await openArtifactStep(page);
  const request = async () => {
    await expect.poll(() => app!.evaluate(() => (globalThis as { opened?: string }).opened), LOADED).toBeTruthy();
    const link = new URL(await app!.evaluate(() => { const g = globalThis as { opened?: string }; const was = g.opened!; delete g.opened; return was; }));
    const ask = link.searchParams.get("q")!;
    return { ask, file: path.join(link.searchParams.get("cwd")!, /artifact-[0-9a-f]{8}\.html/.exec(ask)![0]) };
  };

  await paste("https://example.com/artifact/made-up-release-day");
  await expect.poll(() => inSettings<string>("document.querySelector('.s-add-err')?.textContent"), LOADED).toContain("Paste an artifact's link");

  // Closed while it waits: a page saved after that is nobody's.
  await paste("https://claude.ai/artifact/made-up-release-day?from=share");
  const first = await request();
  expect(first.ask).toContain("https://claude.ai/artifact/made-up-release-day to artifact-");
  expect(await inSettings("document.querySelector('.s-dialog .c-help').textContent")).toContain("isn't public");
  await press("add:x");
  await press("add:artifact");
  await paste("https://claude.ai/artifact/made-up-release-day");
  const { file } = await request();
  expect(path.dirname(file)).toBe(path.join(userData, "from-claude-code"));
  expect(file).not.toBe(first.file);
  fs.copyFileSync(FIXTURE, file);
  await expect.poll(() => inSettings("document.querySelector('#s-dialog-title')?.textContent"), LOADED).toBe("Release day");
  expect(fs.existsSync(file)).toBe(false);
  await press("add:approve");
  await expect.poll(() => inSettings("document.querySelector('dialog.s-dialog[open]') === null"), LOADED).toBe(true);
  // Its page in Settings opens it, and Settings closes.
  await press("open-app:artifact-release-day");
  await expect.poll(() => inArtifact("document.querySelectorAll('#list li').length"), LOADED).toBeGreaterThan(0);
  await expect.poll(() => inSettings(SHOWN).catch(() => false), LOADED).toBeFalsy();
  expect(await left()).toBe("2 of 3 steps left");
});

test("a public artifact's link is all it takes: its page and its own files are downloaded, and the review opens", async () => {
  const userData = temp("lobby-e2e-");
  const page = await launch(userData);
  // Nothing leaves the machine: main's fetch answers as claude.ai's host for one artifact does.
  await app!.evaluate(({ shell }) => {
    const host = "https://00000000-0000-4000-8000-000000000001.frame.claudeusercontent.com/_f/";
    const files: Record<string, string> = {
      "v1/": '<!doctype html><title>Gift list</title><link rel="stylesheet" href="css/style.css"><h1>Gifts</h1><img src="img/one.svg"><img id="still" src="img/one.svg"><button id="b">0</button><dialog><button id="c">Copy</button></dialog><script src="js/app.js"></script>',
      "v1/css/style.css": "h1 { color: rgb(1, 2, 3) }",
      "v1/js/app.js": 'let n = 0; document.getElementById("b").onclick = (e) => { e.target.textContent = ++n; document.querySelector("img").src = "img/two.svg"; };',
      "v1/img/one.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
      "v1/img/two.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>',
    };
    globalThis.fetch = (async (u: URL) => {
      const name = u.href.startsWith(host) ? u.href.slice(host.length) : "";
      if (name === "current/") return new Response(null, { status: 302, headers: { location: "/_f/v1/" } });
      return files[name] === undefined ? new Response("", { status: 404 }) : new Response(files[name], { headers: { "content-type": "text/html" } });
    }) as unknown as typeof fetch;
    const opened = async () => { throw new Error("nothing is opened"); };
    Object.assign(shell, { openExternal: opened, openPath: opened });
  });
  await openArtifactStep(page);
  await paste("https://claude.ai/code/artifact/00000000-0000-4000-8000-000000000001");
  await expect.poll(() => inSettings("document.querySelector('#s-dialog-title')?.textContent"), LOADED).toBe("Gift list");
  await press("add:approve");
  await expect.poll(() => inSettings("document.querySelector('dialog.s-dialog[open]') === null"), LOADED).toBe(true);
  await press("open-app:artifact-gift-list");
  const inGifts = <T>(code: string) => inPage<T>("lobby-app://m-artifact-gift-list/", code);
  await expect.poll(() => inGifts("getComputedStyle(document.querySelector('h1')).color"), LOADED).toBe("rgb(1, 2, 3)");
  await expect.poll(() => inGifts("document.querySelector('img').naturalWidth"), LOADED).toBe(10);
  // Its script comes last, and can still be on its way once the picture shows.
  await expect.poll(() => inGifts("typeof document.getElementById('b').onclick"), LOADED).toBe("function");
  await inGifts("document.getElementById('b').click()");
  expect(await inGifts("document.getElementById('b').textContent")).toBe("1");
  await expect.poll(() => inGifts("document.querySelector('img').naturalWidth"), LOADED).toBe(20);
  // Pictures it makes from its own, shown through a data: and a blob: address.
  expect(await inGifts(`(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 30; canvas.height = 40;
    const load = (img, src) => new Promise((done, failed) => { img.onload = () => done(img); img.onerror = failed; img.src = src; });
    canvas.getContext("2d").drawImage(await load(new Image(), "img/two.svg"), 0, 0);
    canvas.getContext("2d").drawImage(document.getElementById("still"), 0, 0);
    const kept = await load(new Image(), canvas.toDataURL());
    const blob = await new Promise((done) => canvas.toBlob(done));
    const made = await load(new Image(), URL.createObjectURL(blob));
    return [kept.naturalWidth, made.naturalHeight];
  })()`)).toEqual([30, 40]);
  // Copying from inside a dialog: the text is what is selected when the page copies. Nothing reaches the clipboard.
  expect(await inGifts(`(async () => {
    let copied;
    document.execCommand = () => { const e = document.activeElement; copied = e.value?.slice(e.selectionStart, e.selectionEnd); return true; };
    document.querySelector("dialog").showModal();
    document.getElementById("c").focus();
    await navigator.clipboard.writeText("two gifts");
    document.querySelector("dialog").focus();
    return copied;
  })()`)).toBe("two gifts");
});
