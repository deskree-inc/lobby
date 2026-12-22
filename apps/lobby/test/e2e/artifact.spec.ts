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

async function launch(userData: string, env: Record<string, string> = {}): Promise<Page> {
  app = await launchLobby({ args: ["."], env: { ...process.env, ...fakeClaude(), ...env, LOBBY_USER_DATA: userData,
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

test("a pasted link is read by the person's Claude Code, which asks first when someone else made the artifact", async () => {
  test.setTimeout(60_000);
  const page = await launch(temp("lobby-e2e-"), { FAKE_ARTIFACT: FIXTURE, FAKE_ARTIFACT_AS: "foreign" });
  await openArtifactStep(page);
  const paste = async (url: string) => {
    await inSettings(`{ const i = document.querySelector('[data-key="add:url"]'); i.value = ${JSON.stringify(url)}; i.dispatchEvent(new Event("input")); }`);
    await press("add:fetch");
  };
  const why = () => inSettings<string>("document.querySelector('.s-add-err')?.textContent");
  const answer = async (yes: boolean) => {
    const inAsk = <T>(code: string) => inPage<T>("lobby-app://ask/", code);
    await expect.poll(() => inAsk("document.getElementById('a-title')?.textContent"), LOADED).toBe("Let Claude Code read this artifact?");
    expect(await inAsk("document.body.innerText")).toContain("https://claude.ai/artifact/made-up-release-day");
    const button = `document.getElementById("${yes ? "a-open" : "a-not-now"}")`;
    // Allow is off for a moment, so a click still on its way never answers.
    await expect.poll(() => inAsk(`${button}.disabled`), LOADED).toBe(false);
    await inAsk(`${button}.click()`);
  };

  await paste("https://example.com/artifact/made-up-release-day");
  await expect.poll(why, LOADED).toContain("Paste an artifact's link");
  await paste("https://claude.ai/artifact/made-up-release-day?from=share");
  await answer(false);
  await expect.poll(why, LOADED).toContain("wasn't allowed");
  await press("add:fetch");
  await answer(true);
  await expect.poll(() => inSettings("document.querySelector('#s-dialog-title')?.textContent"), LOADED).toBe("Release day");
  await press("add:approve");
  await expect.poll(() => inSettings("document.querySelector('dialog.s-dialog[open]') === null"), LOADED).toBe(true);
  await open(page);
  expect(await left()).toBe("2 of 3 steps left");
});
