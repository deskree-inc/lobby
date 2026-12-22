// JSON-RPC 2.0 over a child's standard input and output, one JSON object per line: the wire of the Agent Client
// Protocol, written by hand so the app ships no runtime package (ADR 0020). It never logs a message, and no error it
// raises carries anything the agent sent.

import type { TaskFailure } from "../../shared/task-failure";

export const ACP_PROTOCOL_VERSION = 1; // the protocolVersion of the recorded initialize in acp-updates.ndjson

const MAX_LINE_BYTES = 8 * 1024 * 1024;
const NEWLINE = 0x0a;
const ERROR_TEXT: Record<number, string> = {
  [-32700]: "Parse error",
  [-32600]: "Invalid request",
  [-32601]: "Method not found",
  [-32602]: "Invalid params",
  [-32603]: "Internal error",
};

export class WireError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

// Thrown by a peer that knows why a prompt failed; the reason goes with the task's end (ADR 0066).
export class AgentFailure extends WireError {
  constructor(readonly failure: TaskFailure) {
    super(-32603, "The agent failed");
  }
}

export interface WirePeer {
  request(method: string, params: unknown): Promise<unknown>;   // rejects with WireError when the agent answers with an error
  notify(method: string, params: unknown): void;
  onRequest(handler: (method: string, params: unknown) => Promise<unknown>): void;   // the agent's own requests; a throw becomes an error reply
  onNotification(handler: (method: string, params: unknown) => void): void;
  close(): void;                                                // every pending request rejects
}

type Id = number | string;
type Pending = { method: string; resolve(v: unknown): void; reject(e: Error): void };

const isId = (v: unknown): v is Id => typeof v === "number" || typeof v === "string";

// bare: the agent leaves the "jsonrpc" member out of every message, as Codex's app server does (ADR 0086). onClose: runs
// once, however the peer closes.
export function wirePeer(fromAgent: NodeJS.ReadableStream, toAgent: NodeJS.WritableStream, opts: { bare?: boolean; onClose?(): void } = {}): WirePeer {
  const version = opts.bare ? {} : { jsonrpc: "2.0" };
  const pending = new Map<Id, Pending>();
  let nextId = 0;
  let closed = false;
  let onRequest: ((method: string, params: unknown) => Promise<unknown>) | undefined;
  let onNotification: ((method: string, params: unknown) => void) | undefined;
  let partial: Buffer[] = [];
  let partialBytes = 0;

  function write(msg: object): void {
    if (!closed) toAgent.write(JSON.stringify(msg) + "\n");
  }

  function answer(id: Id, method: string, params: unknown): void {
    const handler = onRequest;
    const reply = handler
      ? new Promise<unknown>((r) => r(handler(method, params)))
      : Promise.reject(new WireError(-32601, "Method not found"));
    reply.then(
      (result) => write({ ...version, id, result: result === undefined ? null : result }),
      (e: unknown) => {
        const code = e instanceof WireError ? e.code : -32603;
        write({ ...version, id, error: { code, message: ERROR_TEXT[code] ?? "Request failed" } });
      },
    );
  }

  function dispatch(line: string): void {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return;
    const m = msg as Record<string, unknown>;
    if (!opts.bare && m.jsonrpc !== "2.0") return;
    if (typeof m.method === "string") {
      if (isId(m.id)) answer(m.id, m.method, m.params);
      else if (!("id" in m)) onNotification?.(m.method, m.params);
      return;
    }
    if (!isId(m.id)) return;
    const waiting = pending.get(m.id);
    if (!waiting) return;
    const error = m.error as { code?: unknown } | undefined;
    if ("result" in m) {
      pending.delete(m.id);
      waiting.resolve(m.result);
    } else if (typeof error === "object" && error !== null && typeof error.code === "number") {
      pending.delete(m.id);
      waiting.reject(new WireError(error.code, `${waiting.method} was answered with error ${error.code}`));
    }
  }

  // Lines are cut on bytes and decoded whole, so a character split across chunks is read once.
  function onData(chunk: Buffer | string): void {
    let rest = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    while (!closed) {
      const at = rest.indexOf(NEWLINE);
      if (at === -1) {
        partial.push(rest);
        partialBytes += rest.length;
        if (partialBytes > MAX_LINE_BYTES) close();
        return;
      }
      const line = Buffer.concat([...partial, rest.subarray(0, at)]);
      partial = [];
      partialBytes = 0;
      rest = rest.subarray(at + 1);
      if (line.length > MAX_LINE_BYTES) {
        close();
        return;
      }
      dispatch(line.toString("utf8"));
    }
  }

  function close(): void {
    if (closed) return;
    closed = true;
    partial = [];
    fromAgent.removeListener("data", onData);
    fromAgent.removeListener("end", close);
    for (const waiting of pending.values()) waiting.reject(new Error(`${waiting.method}: the connection to the agent closed`));
    pending.clear();
    opts.onClose?.();
  }

  fromAgent.on("data", onData);
  fromAgent.on("end", close);
  fromAgent.on("error", close);

  return {
    request(method, params) {
      if (closed) return Promise.reject(new Error(`${method}: the connection to the agent is closed`));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { method, resolve, reject });
        write({ ...version, id, method, params });
      });
    },
    notify(method, params) {
      write({ ...version, method, params });
    },
    onRequest(handler) {
      onRequest = handler;
    },
    onNotification(handler) {
      onNotification = handler;
    },
    close,
  };
}
