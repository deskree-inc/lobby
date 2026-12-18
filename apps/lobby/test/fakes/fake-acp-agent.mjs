#!/usr/bin/env node
// A stand-in for an agent that speaks the Agent Client Protocol (plan Task 14), such as `agent acp`. It is built
// with the SDK's agent() builder, so it checks Lobby's hand-written client against an independent implementation.
// Its answers are shaped after the exchange experiment 6 recorded. Controls, all optional, come from the environment:
//   FAKE_SCENARIO  allow-flow | exit-nonzero | hangs | asks-extension | signed-out | replay
//   FAKE_OPTIONS   fixture | no-kinds | always-first | always-only | no-allow | question (allow-flow's options)
//   FAKE_ARGS_OUT  file that gets one {"pid","args"} line per launch
//   FAKE_RECV_OUT  file that gets every raw line read from stdin
//   FAKE_ENV_OUT   file that gets {HOME, PATH, USER} from this process's environment
//   FAKE_LEAK      n[:nl|sp], for exit-nonzero: first write to stderr the url of session/new's first mcpServers
//                  entry, then n x characters, so a test can place the cut of a long stderr inside its token; with
//                  nl or sp, write the fake's own line first, then the url, then n line breaks or spaces
//   FAKE_SPLIT     <offset>:<nl|sp>, with FAKE_LEAK: the url is written with a line break or a space put into its
//                  64-character token after <offset> characters, as a program that wraps its own output might
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable, Transform, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { agent, ndJsonStream, RequestError } from "@agentclientprotocol/sdk";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../fixtures/cursor");
const recorded = readFileSync(join(fixtures, "acp-updates.ndjson"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const permissionFixture = JSON.parse(readFileSync(join(fixtures, "acp-permission-request.json"), "utf8"));

const SESSION_ID = "00000000-0000-4000-8000-0000000000aa";
const TOOL_CALL_ID = "00000000-0000-4000-8000-0000000000bb";
const SIGNED_OUT_MARKER = "fake-acp-agent-signed-out-marker";
const scenario = process.env.FAKE_SCENARIO;

if (process.env.FAKE_ARGS_OUT) {
  appendFileSync(process.env.FAKE_ARGS_OUT, JSON.stringify({ pid: process.pid, args: process.argv.slice(2) }) + "\n");
}
if (process.env.FAKE_ENV_OUT) {
  const { HOME, PATH, USER } = process.env;
  writeFileSync(process.env.FAKE_ENV_OUT, JSON.stringify({ HOME, PATH, USER }));
}
// Like a real agent, it lets the event loop read what is already on stdin before it goes.
process.on("SIGTERM", () => setTimeout(() => process.exit(0), 100));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The url with a line break or a space put into its token, as FAKE_SPLIT says, or the url as it is.
function split(url) {
  if (!process.env.FAKE_SPLIT || url === undefined) return url;
  const [offset, by] = process.env.FAKE_SPLIT.split(":");
  const at = url.length - 64 + Number(offset);
  return url.slice(0, at) + (by === "nl" ? "\n" : " ") + url.slice(at);
}

// Every raw line read from stdin, appended before anything parses it.
function tap(record) {
  let partial = "";
  return new Transform({
    transform(chunk, _enc, done) {
      const lines = (partial + chunk.toString("utf8")).split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) if (line !== "") record(line);
      done(null, chunk);
    },
  });
}

function input() {
  const out = process.env.FAKE_RECV_OUT;
  return out ? process.stdin.pipe(tap((line) => appendFileSync(out, line + "\n"))) : process.stdin;
}

// The options of allow-flow's permission request, each built from the fixture's own option shapes.
function options() {
  const [allowOnce, allowAlways, rejectOnce] = permissionFixture.params.options;
  const noKind = ({ kind: _kind, ...rest }) => rest;
  switch (process.env.FAKE_OPTIONS ?? "fixture") {
    case "fixture":
      return [allowOnce, allowAlways, rejectOnce];
    case "no-kinds":
      return [allowOnce, allowAlways, rejectOnce].map(noKind);
    case "always-first":
      return [allowAlways, allowOnce, rejectOnce];
    case "always-only":
      return [allowAlways, rejectOnce];
    case "no-allow":
      return [rejectOnce];
    case "question":
      return [
        { ...allowOnce, optionId: "answer-one", name: "Answer one" },
        { ...allowOnce, optionId: "answer-two", name: "Answer two" },
        { ...rejectOnce, optionId: "__ask_question_skip__", name: "Skip" },
      ];
    default:
      throw new Error(`fake-acp-agent: unknown options ${process.env.FAKE_OPTIONS}`);
  }
}

function selectedAllowOnce(outcome, offered) {
  if (outcome?.outcome !== "selected") return false;
  const option = offered.find((o) => o.optionId === outcome.optionId);
  return option !== undefined && (option.kind === "allow_once" || (option.kind === undefined && option.optionId === "allow-once"));
}

function replay() {
  // Answers each client message with the recorded agent lines that followed the matching recorded one. The ids of
  // replies are rewritten to the client's ids; the agent's own requests keep their recorded ids.
  const ids = new Map(); // recorded request id -> the client's id
  let cursor = 0;
  const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
  const onMessage = (msg) => {
    const at = recorded.findIndex((r, i) => i >= cursor && r.dir === "client->agent");
    if (at === -1) return;
    const want = recorded[at].msg;
    const isRequest = typeof msg.method === "string";
    if (isRequest ? want.method !== msg.method : typeof want.method === "string") return;
    if (isRequest && msg.id !== undefined) ids.set(want.id, msg.id);
    let i = at + 1;
    for (; i < recorded.length && recorded[i].dir === "agent->client"; i++) {
      const out = structuredClone(recorded[i].msg);
      if (out.method === undefined && ids.has(out.id)) out.id = ids.get(out.id);
      send(out);
    }
    cursor = i;
  };
  let partial = "";
  input().on("data", (chunk) => {
    const lines = (partial + chunk.toString("utf8")).split("\n");
    partial = lines.pop() ?? "";
    for (const line of lines) if (line !== "") onMessage(JSON.parse(line));
  });
}

const chosen = {};
function config() {
  const created = recorded.find((r) => r.dir === "agent->client" && r.msg.result?.modes !== undefined);
  const list = created.msg.result.configOptions.map((o) => (chosen[o.id] === undefined ? o : { ...o, currentValue: chosen[o.id] }));
  const model = chosen.model;
  if (process.env.FAKE_EFFORT && model !== undefined && model !== "default[]") {
    list.push({ id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: chosen.effort ?? "default",
      options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }, { value: "default", name: "Default" }] });
  }
  return list;
}

function serve() {
  const initialized = recorded.find((r) => r.dir === "agent->client" && r.msg.id === 0 && r.msg.result?.protocolVersion !== undefined);
  const created = recorded.find((r) => r.dir === "agent->client" && r.msg.result?.modes !== undefined);
  let cancelled;
  let cancel = () => {};
  let leakUrl; // the url of session/new's first mcpServers entry, for FAKE_LEAK

  const update = (client, sessionId, u) => client.notify("session/update", { sessionId, update: u });
  const chunk = (client, sessionId, text) => update(client, sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

  const app = agent({ name: "fake-acp-agent" })
    .onRequest("initialize", () => initialized.msg.result)
    .onRequest("session/new", ({ params }) => {
      if (scenario === "signed-out") throw new RequestError(-32000, SIGNED_OUT_MARKER);
      leakUrl = split(params.mcpServers?.[0]?.url);
      return { sessionId: SESSION_ID, modes: created.msg.result.modes, configOptions: config(), models: created.msg.result.models };
    })
    .onRequest("session/set_mode", () => ({}))
    // The recorded model select; FAKE_EFFORT adds an effort select (as OpenCode sends one) once a model is chosen.
    .onRequest("session/set_config_option", ({ params }) => {
      const option = config().find((o) => o.id === params.configId);
      if (!option?.options.some((o) => o.value === params.value)) throw new RequestError(-32602, "Invalid params");
      chosen[params.configId] = params.value;
      return { configOptions: config() };
    })
    .onNotification("session/cancel", () => cancel())
    .onRequest("session/prompt", async ({ params, client }) => {
      const { sessionId } = params;
      cancelled = new Promise((r) => {
        cancel = r;
      });
      const ended = { stopReason: "cancelled" };
      let stopped = false;
      cancelled.then(() => {
        stopped = true;
      });
      switch (scenario) {
        case "allow-flow": {
          await chunk(client, sessionId, "Making the file.");
          await chunk(client, sessionId, " One moment.");
          const toolCall = { toolCallId: TOOL_CALL_ID, title: "Run made-up command", kind: "execute" };
          await update(client, sessionId, { sessionUpdate: "tool_call", ...toolCall, status: "pending", rawInput: { command: "make-up-a-file" } });
          await update(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: TOOL_CALL_ID, status: "in_progress" });
          const offered = options();
          const asked = client.request("session/request_permission", {
            sessionId,
            toolCall: { ...toolCall, status: "pending", content: permissionFixture.params.toolCall.content },
            options: offered,
          });
          const answer = await Promise.race([asked, cancelled.then(() => null)]);
          if (stopped || answer === null) return ended;
          if (selectedAllowOnce(answer.outcome, offered)) {
            writeFileSync(join(process.cwd(), "hello.txt"), "hi\n");
            await update(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: TOOL_CALL_ID, status: "completed", rawOutput: { exitCode: 0 } });
          } else {
            // As Cursor does: a rejected call ends completed, with no rawOutput.
            await update(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: TOOL_CALL_ID, status: "completed" });
          }
          if (stopped) return ended;
          await chunk(client, sessionId, " Done.");
          return { stopReason: "end_turn" };
        }
        case "exit-nonzero":
          await chunk(client, sessionId, "Starting.");
          await sleep(50);
          if (process.env.FAKE_LEAK && leakUrl) {
            const [n, pad] = process.env.FAKE_LEAK.split(":");
            if (pad === "nl" || pad === "sp") {
              await new Promise((r) => process.stderr.write("fake-acp-agent: exit-nonzero\n", r));
              await new Promise((r) => process.stderr.write(leakUrl + (pad === "nl" ? "\n" : " ").repeat(Number(n)), r));
              process.exit(1);
            }
            await new Promise((r) => process.stderr.write(leakUrl + "x".repeat(Number(n)) + "\n", r));
          }
          await new Promise((r) => process.stderr.write("fake-acp-agent: exit-nonzero\n", r));
          process.exit(1);
          break;
        case "hangs":
          await chunk(client, sessionId, "Waiting.");
          await cancelled;
          return ended;
        case "asks-extension":
          await chunk(client, sessionId, "Asking.");
          await client.request("cursor/ask_question").catch(() => {});
          return stopped ? ended : { stopReason: "end_turn" };
        default:
          throw new Error(`fake-acp-agent: unknown scenario ${scenario}`);
      }
    });

  app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(input())));
}

if (scenario === "replay") replay();
else serve();
