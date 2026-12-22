import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { lstat, readlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { summarizeToolInput, type PermissionAsk } from "../connectors/types";
import { startMcpServer, type McpTool } from "../mcp/server";
import type { PermissionBroker } from "./broker";

export interface PermissionRoute {
  cwd: string;                                                  // real path of the session's working folder
  folders?: string[];                                           // real paths of the folders given with --add-dir
  // toolUseId is the request's tool_use_id; input is the tool's, for a route that checks it, never to keep or show whole
  onAsk(ask: PermissionAsk, toolUseId: string, input: unknown): Promise<{ allow: boolean }>;
}
export interface PermissionEndpoint {
  urlFor(taskId: string, route?: PermissionRoute): string;
  stopped(): boolean;   // true once the server has closed or failed, for whatever reason
  close(): Promise<void>;
}

// The tool results claude accepts (Task 1's fixtures). A deny without a message is refused by the program.
const ALLOW = { content: [{ type: "text" as const, text: JSON.stringify({ behavior: "allow" }) }] };
const DENY = { content: [{ type: "text" as const, text: JSON.stringify({ behavior: "deny", message: "The person denied this." }) }] };

const APPROVE: McpTool = {
  name: "approve",
  description: "Asks the person whether a tool may run.",
  inputSchema: {
    type: "object",
    properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } },
    required: ["tool_name", "input", "tool_use_id"],
  },
};

type Task = { taskId: string; token: Buffer; route?: PermissionRoute };

// Put before an edit's path that is not shown as lying in the task's working folder or one of its folders.
export const OUTSIDE = "Outside the task's folders: ";
const RESOLVE_MS = 1_000;
const MAX_LINKS = 40;

type Fs = { lstat: typeof lstat; readlink: typeof readlink };
export interface EndpointOptions {
  fs?: Partial<Fs>;    // the file calls the summary makes, for tests
  resolveMs?: number;  // how long the summary waits for them
}

// The separator of this platform's paths; Windows also takes "/" inside a path, so both split it there.
const PARTS = sep === "\\" ? /[\\/]/ : "/";
const inside = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);

// The summary of an ask. An edit's path is resolved, link by link, only when it is absolute, has no . or .. part and
// lies in the task's working folder or one of its folders, so the summary never depends on how the harness reads a
// .., and nothing outside those folders is looked up before the person answers. Any other path, one whose links
// leave those folders, and one not resolved in time are shown exactly as given, marked outside. Worked out when the
// ask arrives: a link changed between the ask and the write is not caught.
async function summaryOf(toolName: string, input: unknown, route: PermissionRoute | undefined,
  opts: { fs: Fs; resolveMs: number }): Promise<string> {
  const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const filePath = fields.file_path;
  if ((toolName !== "Write" && toolName !== "Edit") || typeof filePath !== "string") {
    return summarizeToolInput(toolName, input, route?.cwd);
  }
  const roots = route ? [route.cwd, ...(route.folders ?? [])] : [];
  const root = isAbsolute(filePath) && resolve(filePath) === filePath ? roots.find((r) => inside(filePath, r)) : undefined;
  const real = root === undefined ? undefined : await withinTime(realTarget(filePath, root, roots, opts.fs), opts.resolveMs);
  if (real === undefined) return OUTSIDE + filePath;
  return summarizeToolInput(toolName, { ...fields, file_path: real }, route?.cwd);
}

async function withinTime<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((r) => {
    timer = setTimeout(() => r(undefined), ms);
  });
  try {
    return await Promise.race([work.catch(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}

// Where a write to path lands, walked from root, a real folder it lies in, one component at a time. Each link's
// target is walked the same way from the link's folder, or from the root its absolute target names. The walk stops,
// with nothing more looked up, as soon as it would leave every root: at a .. above one, or at an absolute target in
// none. The file, and folders above it that the write makes, need not exist yet. A missing folder followed by .., an
// error, or more than MAX_LINKS links gives undefined.
async function realTarget(path: string, root: string, roots: string[], fs: Fs): Promise<string | undefined> {
  let real = root;
  let todo = path.slice(root.length).split(PARTS);
  let links = 0;
  while (todo.length > 0) {
    const name = todo.shift()!;
    if (name === "" || name === ".") continue;
    if (name === "..") {
      real = dirname(real);
      if (!roots.some((r) => inside(real, r))) return undefined;
      continue;
    }
    const next = join(real, name);
    let found;
    try {
      found = await fs.lstat(next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || todo.includes("..")) return undefined;
      return join(next, ...todo);
    }
    if (!found.isSymbolicLink()) {
      real = next;
      continue;
    }
    if (++links > MAX_LINKS) return undefined;
    const target = await fs.readlink(next);
    if (isAbsolute(target)) {
      // A root is a real path, so a target that names one starts from it; the rest is walked as above.
      const from = roots.find((r) => inside(target, r));
      if (from === undefined) return undefined;
      real = from;
      todo = [...target.slice(from.length).split(PARTS), ...todo];
    } else {
      todo = [...target.split(PARTS), ...todo];
    }
  }
  return real;
}

// The loopback MCP server that `claude --permission-prompt-tool` asks. Each task has its own unguessable path,
// and the tool input it receives is never stored, logged or put in an error.
export async function startPermissionEndpoint(broker: PermissionBroker, options: EndpointOptions = {}): Promise<PermissionEndpoint> {
  const opts = { fs: { lstat, readlink, ...options.fs }, resolveMs: options.resolveMs ?? RESOLVE_MS };
  const tasks = new Map<string, Task>(); // by task id
  let closing: Promise<void> | undefined;

  // Compares against every issued token in constant time, so the answer's timing says nothing about a token.
  // The scope is the task id, so a session opened on one task's address is refused on another's.
  function authorize(path: string): string | undefined {
    const m = /^\/mcp\/([0-9a-f]{64})$/.exec(path);
    if (!m) return undefined;
    const given = Buffer.from(m[1], "utf8");
    let found: Task | undefined;
    for (const task of tasks.values()) {
      if (timingSafeEqual(given, task.token)) found = task;
    }
    return found?.taskId;
  }

  // Any error on the way to an answer is a deny, so this never rejects.
  async function call(scope: string, name: string, args: Record<string, unknown>) {
    try {
      const task = tasks.get(scope);
      if (name !== "approve" || !task) return DENY;
      const toolName = typeof args.tool_name === "string" ? args.tool_name : "";
      const toolUseId = typeof args.tool_use_id === "string" ? args.tool_use_id : "";
      const ask: PermissionAsk = {
        id: randomUUID(), taskId: task.taskId, toolName, summary: await summaryOf(toolName, args.input, task.route, opts),
      };
      const { allow } = await (task.route ? task.route.onAsk(ask, toolUseId, args.input) : broker.ask(ask));
      return allow ? ALLOW : DENY;
    } catch {
      return DENY;
    }
  }

  const server = await startMcpServer({ name: "lobby_perm", version: "0.0.0", authorize, tools: () => [APPROVE], call });

  return {
    urlFor(taskId, route) {
      let task = tasks.get(taskId);
      if (!task) {
        task = { taskId, token: Buffer.from(randomBytes(32).toString("hex"), "utf8") };
        tasks.set(taskId, task);
      }
      if (route) task.route = route;
      return `http://127.0.0.1:${server.port}/mcp/${task.token.toString("utf8")}`;
    },
    stopped: () => server.stopped(),
    close() {
      closing ??= server.close();
      return closing;
    },
  };
}
