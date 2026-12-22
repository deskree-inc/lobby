import { spawn } from "node:child_process";
import type { TaskAgentChoices } from "../../shared/task-agents";
import { taskFailureWords, type TaskFailure } from "../../shared/task-failure";
import { configOptions, legacyModels } from "./acp";
import type { AcpAgentSpec } from "./acp-agents";
import { ACP_PROTOCOL_VERSION, WireError, wirePeer } from "./acp-wire";

const PROBE_MS = 30_000;
const NO_ANSWER = "The agent did not list its models.";
const MAX_OPTIONS = 500;

type Fields = Record<string, unknown>;
const fields = (v: unknown): Fields => (typeof v === "object" && v !== null ? (v as Fields) : {});

// What an agent offers for Lobby's tasks (ADR 0083): it is started in its protocol mode in an empty folder of
// Lobby's own, asked for a session, and ended. With model, that model is selected first, so the efforts are its own.
// Nothing is prompted, and nothing the agent says beyond the names of its models and efforts is kept.
export async function acpChoices(spec: AcpAgentSpec, cwd: string, model?: string): Promise<TaskAgentChoices> {
  const lacks = (missing: TaskFailure): TaskAgentChoices => ({ models: [], efforts: [], error: taskFailureWords(missing, spec.id), missing });
  const command = await spec.command();
  if (!command) return lacks("not-installed");
  if (await spec.unsafe?.(cwd)) return lacks("setting");
  const env = { ...command.env, ...spec.envFor?.({ cwd, mode: "read-only" }) };
  let child;
  try {
    child = spawn(command.file, command.args, { cwd, windowsHide: true, stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, ...env } });
  } catch {
    return { models: [], efforts: [], error: NO_ANSWER };
  }
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  const p = spec.peer?.(child.stdout, child.stdin, { cwd, mode: "read-only" }) ?? wirePeer(child.stdout, child.stdin);
  p.onRequest(async () => {
    throw new WireError(-32601, "Method not found");
  });
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    p.close();
  }, PROBE_MS);
  try {
    await p.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {} });
    const created = fields(await p.request("session/new", { cwd, mcpServers: [] }));
    let options = configOptions(created.configOptions);
    const first = options.find((o) => o.category === "model") ?? options.find((o) => o.id === "model");
    const defaultModel = typeof first?.currentValue === "string" ? first.currentValue : legacyModels(created)?.current;
    const sessionId = created.sessionId;
    if (model !== undefined && typeof sessionId === "string") {
      const current = options.find((o) => o.category === "model" || o.id === "model");
      if (current?.options.some((o) => o.value === model) && current.currentValue !== model) {
        const set = fields(await p.request("session/set_config_option", { sessionId, configId: current.id, value: model }).catch(() => ({})));
        if (set.configOptions !== undefined) options = configOptions(set.configOptions);
      }
    }
    const modelOpt = options.find((o) => o.category === "model") ?? options.find((o) => o.id === "model");
    const legacy = modelOpt ? undefined : legacyModels(created);
    const effortOpt = options.find((o) => o.category === "thought_level");
    const defaultEffort = typeof effortOpt?.currentValue === "string" ? effortOpt.currentValue : undefined;
    return {
      models: (modelOpt?.options ?? legacy?.options ?? []).slice(0, MAX_OPTIONS),
      efforts: (effortOpt?.options ?? []).slice(0, MAX_OPTIONS),
      ...(defaultModel === undefined ? {} : { defaultModel }),
      ...(defaultEffort === undefined ? {} : { defaultEffort }),
    };
  } catch (e) {
    if (e instanceof WireError && e.code === -32000) return lacks("signed-out");
    // No answer at all, though there was time for one: the program could not run, or ended.
    return !(e instanceof WireError) && !late ? lacks("unknown") : { models: [], efforts: [], error: NO_ANSWER };
  } finally {
    clearTimeout(timer);
    p.close();
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), 2_000).unref();
  }
}
