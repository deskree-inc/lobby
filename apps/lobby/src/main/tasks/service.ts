import type { HarnessId } from "../../shared/types";
import type { TaskToolScope, ToolScopeSpec } from "../connector/server";
import {
  SessionBusyError,
  type ConnectorSession, type HarnessConnector, type PermissionAsk, type SessionRequest, type TaskEvent,
  type TaskHandle,
} from "../connectors/types";
import type { GlanceStore } from "../glance/store";
import type { GlanceEvent } from "../glance/state";
import type { PermissionBroker } from "../permissions/broker";

export interface TaskService {
  harnesses(): Promise<{ id: HarnessId; installed: boolean; version?: string; reason?: string }[]>;
  // tools: the spec of the session's own scope of Lobby's tools, given to the connector while the session is open
  openSession(harness: HarnessId, req: SessionRequest, opts?: { startedBy?: string; tools?: ToolScopeSpec }): Promise<string>; // the session's id
  prompt(session: string, text: string): Promise<string>;                    // the task id of the new turn
  onTaskEvent(cb: (taskId: string, e: TaskEvent) => void): () => void;
  cancelTask(taskId: string): Promise<void>;
  closeSession(session: string): Promise<void>;
  onPermissions(cb: (pending: PermissionAsk[]) => void): () => void;       // each ask of a session opened with startedBy carries it
  answerPermission(id: string, allow: boolean): void;
  close(): Promise<void>;                                                     // closes every session, denies everything pending
}

const NO_CONNECTOR = "No connector for that harness";
const NO_SESSION = "No open session with that id";
const NO_TASK = "No running task with that id";
const BUSY = "Another task of this session is running";

// A store event without the fields the service fills in for every write.
type Change = GlanceEvent extends infer E ? (E extends GlanceEvent ? Omit<E, "harness" | "sessionId" | "cwd" | "at" | "title" | "surface"> : never) : never;

// What the service holds for one session. Never a prompt's text, an ask's summary or a tool's input.
type Session = {
  conn: ConnectorSession;
  harness: HarnessId;
  cwd: string;
  title?: string;                                 // written on every store event
  startedBy?: string;                             // stamped on every ask reported
  scope?: TaskToolScope;                          // the session's tools, closed when it closes
  key: string;                                    // the store row's session id: the harness's, once known
  task?: { id: string; handle: TaskHandle };      // the running turn
  busy: boolean;                                  // from prompt until that turn's done
  asks: Set<string>;                              // ids of asks still open
  closing: boolean;
  ended: boolean;                                 // ended was applied: nothing more is written
};

export function createTaskService(deps: { connectors: HarnessConnector[]; broker: PermissionBroker; store: GlanceStore; now(): number;
  scopeFor?(spec: ToolScopeSpec): TaskToolScope }): TaskService {
  const { connectors, broker, store, now } = deps;
  const sessions = new Map<string, Session>();   // by the connector session's id
  const tasks = new Map<string, Session>();      // running turns, by task id
  const listeners = new Set<(taskId: string, e: TaskEvent) => void>();

  function apply(s: Session, key: string, change: Change): void {
    const title = s.title === undefined ? {} : { title: s.title };
    store.applyFromLobby({ ...change, harness: s.harness, sessionId: key, cwd: s.cwd, ...title, at: now() });
  }

  // Only the Claude Code connector's toolName is a tool's name; any other may be a title holding a command.
  function asked(s: Session, toolName: string | undefined): Change {
    return s.harness === "claude-code" && toolName !== undefined ? { kind: "permission-asked", toolName } : { kind: "permission-asked" };
  }

  // Moves the row to the harness's session id once the connector knows it, in one synchronous run.
  function rekey(s: Session): void {
    const key = s.conn.sessionId ?? s.conn.id;
    if (s.ended || key === s.key) return;
    const old = s.key;
    s.key = key;
    apply(s, old, { kind: "ended" });
    // A protocol agent picks its own session id, and may give one another open session already holds: that row stays.
    const held = [...sessions.values()].some((o) => o !== s && !o.ended && o.harness === s.harness && o.key === key);
    if (!held) apply(s, key, { kind: "ended" }); // drops a hook row that got there first
    apply(s, key, { kind: "started" });
    if (s.task) apply(s, key, { kind: "prompted" });
    const open = broker.pending().filter((a) => s.asks.has(a.id)).at(-1);
    if (open) apply(s, key, asked(s, open.toolName));
  }

  // Every store write for a session goes through here: none after ended, and always under the current key.
  function write(s: Session, change: Change): void {
    if (s.ended) return;
    rekey(s);
    apply(s, s.key, change);
  }

  // The one owner of permission-settled: every open ask that has left the broker, however it ended.
  broker.onChange((pending) => {
    const still = new Set(pending.map((a) => a.id));
    for (const s of sessions.values()) {
      for (const id of [...s.asks]) {
        if (still.has(id)) continue;
        s.asks.delete(id);
        write(s, { kind: "permission-settled" });
      }
    }
  });

  function forward(taskId: string, e: TaskEvent): void {
    for (const cb of [...listeners]) cb(taskId, e);
  }

  function finishTurn(s: Session, taskId: string, done: TaskEvent): void {
    s.busy = false;
    broker.denyAllFor(taskId);
    write(s, { kind: "turn-ended" });
    tasks.delete(taskId);
    if (s.task?.id === taskId) s.task = undefined;
    // Last, so a listener may prompt the session again from inside done.
    forward(taskId, done);
  }

  async function closeSession(id: string): Promise<void> {
    const s = sessions.get(id);
    if (!s) throw new Error(NO_SESSION);
    s.closing = true;
    if (s.task) broker.denyAllFor(s.task.id);
    try {
      await s.conn.close();
    } finally {
      s.scope?.close();
    }
    write(s, { kind: "ended" });
    s.ended = true;
    if (s.task) tasks.delete(s.task.id);
    sessions.delete(id);
  }

  return {
    async harnesses() {
      return Promise.all(connectors.map(async (c) => ({ id: c.id, ...(await c.available()) })));
    },

    async openSession(harness, req, opts) {
      const connector = connectors.find((c) => c.id === harness);
      if (!connector) throw new Error(NO_CONNECTOR);
      const scope = opts?.tools !== undefined && deps.scopeFor ? deps.scopeFor(opts.tools) : undefined;
      let conn: ConnectorSession;
      try {
        conn = connector.openSession(scope ? { ...req, lobbyTools: { url: scope.url } } : req);
      } catch (error) {
        scope?.close();
        throw error;
      }
      const s: Session = {
        conn, harness, cwd: req.cwd, key: conn.sessionId ?? conn.id, busy: false, asks: new Set(), closing: false, ended: false,
      };
      if (req.title !== undefined) s.title = req.title;
      if (opts?.startedBy !== undefined) s.startedBy = opts.startedBy;
      if (scope) s.scope = scope;
      sessions.set(conn.id, s);
      write(s, { kind: "started" });
      return conn.id;
    },

    async prompt(session, text) {
      const s = sessions.get(session);
      if (!s || s.closing) throw new Error(NO_SESSION);
      if (s.busy) throw new SessionBusyError(BUSY);
      s.busy = true;
      let taskId = "";
      const handle = s.conn.prompt(text, {
        onEvent(e) {
          rekey(s);
          if (e.type === "done") finishTurn(s, taskId, e);
          else forward(taskId, e);
        },
        onPermission(ask) {
          rekey(s);
          s.asks.add(ask.id);
          write(s, asked(s, ask.toolName));
          return broker.ask(ask);
        },
      });
      taskId = handle.id;
      handle.done.catch(() => {});
      write(s, { kind: "prompted" });
      s.task = { id: taskId, handle };
      tasks.set(taskId, s);
      return taskId;
    },

    onTaskEvent(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },

    async cancelTask(taskId) {
      const s = tasks.get(taskId);
      if (!s?.task || s.task.id !== taskId) throw new Error(NO_TASK);
      broker.denyAllFor(taskId);
      await s.task.handle.cancel();
    },

    closeSession,

    // The broker keeps only an ask's four fields, so startedBy is added here, from the session the ask is of.
    onPermissions(cb) {
      return broker.onChange((pending) => cb(pending.map((ask) => {
        const startedBy = [...sessions.values()].find((s) => s.asks.has(ask.id))?.startedBy;
        return startedBy === undefined ? ask : { ...ask, startedBy };
      })));
    },

    answerPermission(id, allow) {
      broker.answer(id, allow);
    },

    async close() {
      broker.denyAll();
      await Promise.all([...sessions.keys()].map(closeSession));
    },
  };
}
