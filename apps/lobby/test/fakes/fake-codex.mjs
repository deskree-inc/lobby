#!/usr/bin/env node
// A stand-in for `codex app-server` (ADR 0086). Its messages are shaped after runs of codex-cli 0.179.0. Controls, all
// optional, come from the environment:
//   FAKE_SCENARIO  allow-flow | exit-nonzero | hangs | signed-out | other-rules | fails | retries | edits | edits-many | tool | question
//   FAKE_ERROR     for fails: the turn's codexErrorInfo, as JSON
//   FAKE_ARGS_OUT  file that gets one {"pid","args"} line per launch
//   FAKE_RECV_OUT  file that gets every raw line read from stdin
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const { FAKE_SCENARIO: scenario = "allow-flow", FAKE_ARGS_OUT, FAKE_RECV_OUT, FAKE_ERROR } = process.env;
if (FAKE_ARGS_OUT) appendFileSync(FAKE_ARGS_OUT, `${JSON.stringify({ pid: process.pid, args: process.argv.slice(2) })}\n`);
process.on("SIGTERM", () => setTimeout(() => process.exit(0), 100));

const threadId = "00000000-0000-7000-8000-0000000000aa";
const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const waiting = new Map();
let asked = 0;
const ask = (method, params) => new Promise((resolve) => {
  const id = asked++;
  waiting.set(id, resolve);
  send({ method, id, params });
});
let turns = 0;
let turnId;
let cwd;

const item = (kind, it) => send({ method: `item/${kind}`, params: { item: it, threadId, turnId } });
const say = (itemId, delta) => send({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId, delta } });
const end = (status, error = null) => send({ method: "turn/completed", params: { threadId, turn: { id: turnId, items: [], status, error } } });

async function play() {
  const base = { threadId, turnId, itemId: "call-1" };
  // Another thread's traffic, such as a subagent's, is not the task's.
  send({ method: "item/agentMessage/delta", params: { threadId: "another-thread", turnId: "x", itemId: "x", delta: "not for the task" } });
  switch (scenario) {
    case "fails": return end("failed", { message: "fake-codex-marker", codexErrorInfo: JSON.parse(FAKE_ERROR ?? "null") });
    case "retries": return send({ method: "error", params: { error: { message: "Reconnecting...", codexErrorInfo: "other" }, willRetry: true, threadId, turnId } });
    case "hangs": return say("m1", "Working.");
    case "exit-nonzero":
      say("m1", "Working.");
      process.stderr.write("fake codex: exit-nonzero\n");
      setTimeout(() => process.exit(1), 50);
      return;
    case "edits":
    case "edits-many": {
      const paths = scenario === "edits" ? ["a.txt"] : ["a.txt", "b.txt"];
      const change = { type: "fileChange", id: "call-1", changes: paths.map((p) => ({ path: `${cwd}/${p}`, kind: { type: "add" }, diff: "x" })), status: "inProgress" };
      item("started", change);
      const { decision } = await ask("item/fileChange/requestApproval", { ...base, reason: null, grantRoot: null });
      item("completed", { ...change, status: decision === "accept" ? "completed" : "declined" });
      return end("completed");
    }
    case "tool": {
      const call = { type: "mcpToolCall", id: "call-1", server: "lobby", tool: "act", arguments: { a: 1 }, status: "inProgress" };
      item("started", call);
      const { action } = await ask("mcpServer/elicitation/request", {
        threadId, turnId, serverName: "lobby", mode: "form", message: "Allow?", requestedSchema: { type: "object", properties: {} },
        _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "act", tool_params: { a: 1 } },
      });
      item("completed", { ...call, status: action === "accept" ? "completed" : "failed" });
      return end("completed");
    }
    case "question":
      await ask("mcpServer/elicitation/request", { threadId, turnId, serverName: "other", mode: "url", _meta: null, message: "Open this", url: "https://example.test" });
      await ask("item/permissions/requestApproval", { ...base, permissions: { network: { enabled: true } } });
      return end("completed");
    default: {
      say("m1", "I will make a file.");
      const command = { type: "commandExecution", id: "call-1", command: "/bin/sh -lc 'touch hello.txt'", cwd, status: "inProgress" };
      item("started", command);
      const { decision } = await ask("item/commandExecution/requestApproval", { ...base, kind: "command", command: command.command, cwd, reason: "retry without sandbox?" });
      if (decision === "cancel") return;
      if (decision === "accept") writeFileSync(`${cwd}/hello.txt`, "hello\n");
      item("completed", { ...command, status: decision === "accept" ? "completed" : "declined" });
      say("m2", "Done.");
      return end("completed");
    }
  }
}

const model = (id, displayName, efforts, defaultReasoningEffort) => ({
  id, model: id, displayName, hidden: false, supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort, description: "" })), defaultReasoningEffort,
});

function answer({ method, params }) {
  switch (method) {
    case "initialize": return { userAgent: "fake" };
    case "account/read": return { account: scenario === "signed-out" ? null : { type: "chatgpt", email: null, planType: "plus" }, requiresOpenaiAuth: true };
    case "thread/start":
      cwd = params.cwd;
      return {
        thread: { id: threadId }, model: "made-large", reasoningEffort: null, approvalsReviewer: params.approvalsReviewer,
        approvalPolicy: scenario === "other-rules" ? "on-request" : params.approvalPolicy, sandbox: { type: "readOnly", networkAccess: false },
      };
    case "model/list": return { data: [model("made-large", "Made Large", ["low", "high", "xhigh"], "high"), model("made-small", "Made Small", ["low", "medium"], "low"), { ...model("made-hidden", "Hidden", [], "low"), hidden: true }] };
    case "turn/start":
      turnId = `turn-${++turns}`;
      setImmediate(() => void play());
      return { turn: { id: turnId, status: "inProgress" } };
    case "turn/interrupt":
      setImmediate(() => end("interrupted"));
      return {};
    default: return undefined;
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (FAKE_RECV_OUT) appendFileSync(FAKE_RECV_OUT, `${line}\n`);
  const msg = JSON.parse(line);
  if (msg.method === undefined) {
    waiting.get(msg.id)?.(msg.result ?? {});
    waiting.delete(msg.id);
  } else if (msg.id !== undefined) {
    const result = answer(msg);
    send(result === undefined ? { id: msg.id, error: { code: -32601, message: "no such method" } } : { id: msg.id, result });
  }
}).on("close", () => process.exit(0));
