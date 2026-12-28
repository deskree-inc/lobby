// Turns on "Agents that can use Lobby's tools" in a packaged Lobby on Windows as a person does (ADR 0106), then starts
// what each agent's own file now says to start and uses Lobby's tools through it. Only the agents whose entry Lobby
// writes itself: Claude Code's and Codex's need their real programs (agent-tools.live.test.ts). Used by
// scripts/smoke-packaged.mjs.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function fail(message) {
  throw new Error(`smoke-agents: ${message}`);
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

const inSettings = (app, code) => app.evaluate(async ({ webContents }, js) => {
  const contents = webContents.getAllWebContents().find((c) => c.getURL().startsWith("lobby-app://settings/"));
  return contents === undefined ? undefined : contents.executeJavaScript(js);
}, code);

// The stand-ins that make the three agents count as installed. Nothing starts them.
export function standInAgents(bin) {
  for (const name of ["agent", "opencode", "agy"]) writeFileSync(join(bin, `${name}.cmd`), "@exit /b 0\r\n");
}

const inFile = (file) => () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).mcpServers?.lobby?.command : undefined);

async function fromPlugin(file) {
  if (!existsSync(file)) return undefined;
  const config = {};
  await (await (await import(pathToFileURL(file).href)).LobbyTools()).config(config);
  return config.mcp.lobby.command[0];
}

// An agent's side of the exchange, on the program its entry names.
function ask(command, requests) {
  return new Promise((resolve, reject) => {
    execFile(command, [], { timeout: 30_000 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line)));
    }).stdin.end(requests.map(([method, params], id) => `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`).join(""));
  });
}

// `profile` holds the temp files Lobby uses in place of the person's when LOBBY_CLAUDE_SETTINGS names one in it, and is
// Lobby's own folder too.
export async function smokeAgents(app, page, profile) {
  const agents = [
    { id: "cursor", entry: inFile(join(profile, "lobby-test-cursor", "mcp.json")) },
    { id: "opencode", entry: () => fromPlugin(join(profile, "lobby-test-opencode", "plugins", "lobby-tools.js")) },
    { id: "antigravity", entry: inFile(join(profile, "lobby-test-antigravity", "mcp_config.json")) },
  ];
  await page.evaluate(() => window.lobbyBoard.openSettings());
  await until("Settings shows its Agents page", () => inSettings(app, `(() => {
    const side = document.querySelector('[data-key="side:agents"]');
    side?.click();
    return side !== null;
  })()`));
  for (const { id, entry } of agents) {
    const sw = `document.querySelector('[data-key="operate:${id}"]')`;
    const checked = async (as) => await inSettings(app, `${sw}?.getAttribute("aria-checked")`) === as;
    await until(`${id}'s switch can be turned on`, () => inSettings(app, `${sw} !== null && !${sw}.disabled`));
    await inSettings(app, `${sw}.click(); true`);
    await until(`${id}'s dialog is open`, () => inSettings(app, `document.querySelector("dialog.s-confirm")?.open === true`));
    await new Promise((r) => setTimeout(r, 600));             // the dialog takes no yes in its first moment
    await inSettings(app, `document.querySelector('[data-key="confirm:yes"]').click(); true`);
    const command = await until(`${id} has Lobby's entry`, entry);
    if (command !== join(profile, "lobby-bridge.exe")) fail(`${id}'s entry runs ${command}`);
    await until(`${id}'s switch is on`, () => checked("true"));
    const [hello, listed, called] = await ask(command, [["initialize", { protocolVersion: "2025-06-18" }], ["tools/list"], ["tools/call", { name: "read_board", arguments: {} }]]);
    const tools = listed.result.tools.map((t) => t.name);
    if (hello.result.serverInfo.name !== "lobby" || !tools.includes("read_board")) fail(`${id} was given ${JSON.stringify(tools)}`);
    if (called.result.isError || JSON.parse(called.result.content[0].text).ok !== true) fail(`${id}'s call answered ${JSON.stringify(called)}`);
    console.log(`smoke-agents: ${id} reached ${tools.length} of Lobby's tools and read the board`);
  }
  for (const { id, entry } of agents) {
    await inSettings(app, `document.querySelector('[data-key="operate:${id}"]').click(); true`);
    await until(`${id}'s entry is gone`, async () => (await entry()) === undefined);
  }
  const [down] = await ask(join(profile, "lobby-bridge.exe"), [["tools/call", { name: "read_board", arguments: {} }]]);
  if (down.result.isError !== true) fail("a call still went through with every switch off");
  console.log("smoke-agents: every switch turned off took its entry away");
}
