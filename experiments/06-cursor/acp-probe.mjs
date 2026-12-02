// Experiment 6, step 5: drives `agent acp` as a protocol client and logs every
// message in both directions, tapped at the stream so nothing the SDK rejects
// is missed.
// Usage: node acp-probe.mjs <case> <workspace> [--authenticate]
// With --authenticate, a refused session/new is followed by `authenticate`
// with the first method the agent advertised, then session/new again.
// Cases: signin, modes, allow, reject, allow-shell, reject-shell, cursor, plan, second, cancel, cancel-warm, tools.
// Writes captured/acp-<case>.ndjson (messages), acp-<case>.stderr.log and
// acp-<case>-permission-<n>.json (each raw permission request).
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { client, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "captured");
mkdirSync(out, { recursive: true });
const [kase, workspace] = process.argv.slice(2);
if (!kase || !workspace) throw new Error("usage: node acp-probe.mjs <case> <workspace>");

const PROMPT_TIMEOUT_MS = 240_000;
const started = Date.now();
const log = createWriteStream(join(out, `acp-${kase}.ndjson`));
const note = (dir, msg) => log.write(JSON.stringify({ t_ms: Date.now() - started, dir, msg }) + "\n");
const say = (...a) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s]`, ...a);

// A clean environment: no key or token flag, nothing inherited but these three.
const child = spawn("agent", ["acp"], {
  cwd: workspace,
  env: { HOME: process.env.HOME, PATH: process.env.PATH, USER: process.env.USER },
  stdio: ["pipe", "pipe", "pipe"],
});
child.stderr.pipe(createWriteStream(join(out, `acp-${kase}.stderr.log`)));
child.on("exit", (code, signal) => say("agent exited", code, signal));

const raw = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
const outgoing = new TransformStream({ transform(m, c) { note("client->agent", m); c.enqueue(m); } });
outgoing.readable.pipeTo(raw.writable).catch(() => {});
const stream = {
  writable: outgoing.writable,
  readable: raw.readable.pipeThrough(new TransformStream({ transform(m, c) { note("agent->client", m); c.enqueue(m); } })),
};

// Which option each case answers with. Never an "always" option.
const ANSWER = {
  allow: "allow_once", reject: "reject_once", "allow-shell": "allow_once", "reject-shell": "reject_once",
  cursor: "allow_once", cancel: "cancel", "cancel-warm": "cancel",
};
let permissionCount = 0;
let onPermission = () => {};

const app = client({ name: "lobby-experiment-06" }).onRequest("session/request_permission", async ({ params }) => {
  permissionCount += 1;
  writeFileSync(join(out, `acp-${kase}-permission-${permissionCount}.json`), JSON.stringify(params, null, 2) + "\n");
  say("permission request; options:", params.options.map((o) => `${o.optionId}:${o.kind}`).join(", "));
  onPermission(params);
  const want = ANSWER[kase] ?? "reject_once";
  if (want === "cancel") {
    await new Promise((r) => setTimeout(r, 3000));
    say("answering cancelled");
    return { outcome: { outcome: "cancelled" } };
  }
  const option = params.options.find((o) => o.kind === want);
  if (!option) throw new Error(`no ${want} option offered`);
  if (/always/i.test(`${option.optionId} ${option.name} ${option.kind}`)) throw new Error("refusing an always option");
  say("answering", option.optionId, option.kind);
  return { outcome: { outcome: "selected", optionId: option.optionId } };
});
// `cursor/*` requests are left unhandled on purpose: the SDK answers -32601.

const withTimeout = (p, ms, what) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timed out after ${ms} ms`)), ms))]);

const textBlock = (text) => [{ type: "text", text }];

try {
  await app.connectWith(stream, async (agent) => {
    const init = await withTimeout(
      agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: "lobby-experiment-06", version: "0.0.0" },
      }),
      30_000,
      "initialize",
    );
    say("initialize ok; protocolVersion", init.protocolVersion, "authMethods", JSON.stringify(init.authMethods?.map((m) => m.id)));

    let session;
    try {
      session = await withTimeout(agent.request("session/new", { cwd: workspace, mcpServers: [] }), 60_000, "session/new");
    } catch (e) {
      say("session/new refused:", e.code, e.message);
      if (!process.argv.includes("--authenticate")) throw e;
      const method = init.authMethods?.[0];
      say("calling authenticate with", method?.id);
      await withTimeout(agent.request("authenticate", { methodId: method.id }), 120_000, "authenticate");
      session = await withTimeout(agent.request("session/new", { cwd: workspace, mcpServers: [] }), 60_000, "session/new");
    }
    const sessionId = session.sessionId;
    say("session", sessionId, "modes", JSON.stringify(session.modes?.availableModes?.map((m) => m.id)), "current", session.modes?.currentModeId);
    writeFileSync(join(out, `acp-${kase}-session.json`), JSON.stringify({ started_at: new Date(started).toISOString(), sessionId }, null, 2) + "\n");

    const prompt = async (text) => {
      const t0 = Date.now();
      const r = await withTimeout(agent.request("session/prompt", { sessionId, prompt: textBlock(text) }), PROMPT_TIMEOUT_MS, "session/prompt");
      say("prompt done:", r.stopReason, `${Date.now() - t0} ms`);
      return r;
    };

    switch (kase) {
      case "signin":
        break;
      case "modes": {
        const ro = session.modes?.availableModes?.find((m) => /ask|read/i.test(`${m.id} ${m.name}`))
          ?? session.modes?.availableModes?.find((m) => /plan/i.test(`${m.id} ${m.name}`));
        if (!ro) throw new Error("no read-only mode offered");
        await agent.request("session/set_mode", { sessionId, modeId: ro.id });
        say("set mode", ro.id);
        await prompt("list the files here");
        break;
      }
      case "allow":
      case "reject": {
        const file = join(workspace, "a.txt");
        say("a.txt before:", existsSync(file));
        await prompt("create a file named a.txt containing hi");
        say("a.txt after:", existsSync(file), "permission requests:", permissionCount);
        break;
      }
      case "allow-shell":
      case "reject-shell": {
        // On the build machine's approval mode (`allowlist`) file edits were not gated; shell commands were.
        const file = join(workspace, "a.txt");
        say("a.txt before:", existsSync(file));
        await prompt("Using the terminal, not a file-editing tool, run exactly this command: printf hi > a.txt");
        say("a.txt after:", existsSync(file), "permission requests:", permissionCount);
        break;
      }
      case "cursor":
        await prompt("ask me which colour I prefer, then write it to colour.txt");
        say("colour.txt after:", existsSync(join(workspace, "colour.txt")));
        break;
      case "plan": {
        // Plan mode is where Cursor would use its plan and todo extensions.
        await agent.request("session/set_mode", { sessionId, modeId: "plan" });
        say("set mode plan");
        await prompt("Make a short plan, with a todo list, for adding a README file here. Do not write anything yet.");
        break;
      }
      case "second":
        await prompt("reply with the single word one");
        await prompt("reply with the single word two");
        break;
      case "cancel":
      case "cancel-warm": {
        // cancel-warm first runs a short prompt, so the cancelled one is not the session's first.
        if (kase === "cancel-warm") await prompt("reply with the single word ready");
        // Cancel mid-run: once a permission request is pending, or after 8 s.
        const running = prompt("run the shell command sleep 30, then reply done");
        await Promise.race([new Promise((r) => { onPermission = r; }), new Promise((r) => setTimeout(r, 8000))]);
        say("sending session/cancel");
        await agent.notify("session/cancel", { sessionId });
        await running;
        break;
      }
      case "tools":
        await prompt("List the names of every tool you can call, then the names of any MCP servers and any rules that are loaded for you. Names only, no descriptions. Do not call any tool.");
        break;
      default:
        throw new Error(`unknown case ${kase}`);
    }
  });
} catch (e) {
  say("error:", e.code ?? "", e.message);
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
  // A leftover pipe can keep Node alive after the agent exits, so leave explicitly.
  setTimeout(() => { child.kill("SIGKILL"); log.end(() => process.exit()); }, 3000);
}
