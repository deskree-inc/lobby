// The "Let my agent operate Lobby" switch, as a service of the main process. It is the only owner of the
// connector's server: it listens only while a harness's switch is on, writes the bridge and its address file,
// and asks the harness's installer to add or remove Lobby's entry. Which switches are on is read from
// config.json each time and saved only through updateConfig. The address file exists only while the server
// listens: it is removed at start, when a listen fails and whenever the server stops, however it stops, so the
// bridge never sends the secret path to a program that took the port after Lobby. Every time the server starts
// listening it gets a new token, saved before it listens, so a secret path that a program on that port may have
// seen while Lobby was not listening is never accepted again. Nothing holds the token but config.json and the
// address file: the harness's entry names only the bridge, which reads the address at each call.
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { HarnessId } from "../../shared/types";
import type { Commands } from "../commands";
import { ensureConnectorAddress, loadOrCreateConfig, updateConfig } from "../config";
import type { McpTool } from "../mcp/server";
import type { Drafts } from "../microapps/drafts";
import type { MicroappRegistry } from "../microapps/registry";
import type { ToolRegistry } from "../microapps/tools";
import { BRIDGE_ADDRESS_FILE, NO_BRIDGE_PROGRAM, writeBridge, writeBridgeAddress, writeBridgeProgram } from "./bridge";
import type { AgentInstaller } from "./installer";
import { microappConnectorTools } from "./microapp-tools";
import { startConnectorServer, type ConnectorServer } from "./server";
import { connectorTools } from "./tools";

export interface AgentStatus { on: boolean; reachable: boolean; reason?: string; covers: "terminal and desktop" | "terminal"; installed: boolean }
export interface AgentConnector {
  status(id: HarnessId): Promise<AgentStatus>;
  plan(id: HarnessId): Promise<string>;
  connect(id: HarnessId): Promise<void>;
  disconnect(id: HarnessId): Promise<void>;
  start(): Promise<void>;                                   // at Lobby's start: listens only if a saved switch is on, and starts no program
  close(): Promise<void>;
  refreshTools(): Promise<void>;                            // rewrites the bridge with the current list
}

const NO_INSTALLER = "Lobby cannot connect an agent for this harness yet";
const NOT_INSTALLED = "It isn't installed on this computer";
const NOT_LISTENING = "Lobby could not start its connector.";

// installed: whether the harness's program or desktop app is found (ADR 0077). A switch turns on only for one that is.
// bridgeProgram: on Windows, the bridge program that came with this Lobby (ADR 0106); elsewhere the bridge is a script.
export function createAgentConnector(deps: { dir: string; commands: Commands; bridgeProgram?: string; installers: Partial<Record<HarnessId, AgentInstaller>>;
  installed(id: HarnessId): Promise<boolean>;
  microapps?: { registry: MicroappRegistry; tools: ToolRegistry; outside(id: string): boolean };
  drafts?: Pick<Drafts, "newFolder"> }): AgentConnector {
  const { dir } = deps;
  let server: ConnectorServer | undefined;
  let reason: string | undefined; // why the last listen failed, until one succeeds
  let queue: Promise<unknown> = Promise.resolve();

  // Every method runs after the ones called before it.
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work);
    queue = run.catch(() => {});
    return run;
  }

  function installerFor(id: HarnessId): AgentInstaller {
    const installer = deps.installers[id];
    if (installer === undefined) throw new Error(NO_INSTALLER);
    return installer;
  }

  async function switchedOn(): Promise<HarnessId[]> {
    return (await loadOrCreateConfig(dir)).agentOn ?? [];
  }

  const listening = () => server !== undefined && !server.stopped();

  // The board's commands and the draft tool, then the tools of each microapp whose outside-tools switch is on now. A harness session
  // reads the bridge's list when it starts, so a rewrite reaches only the sessions started after it.
  const tools = (): McpTool[] => [...connectorTools(), ...(deps.microapps ? microappConnectorTools(deps.microapps) : [])];

  const bridge = () => (deps.bridgeProgram === undefined ? writeBridge(dir, tools()) : writeBridgeProgram(dir, tools(), deps.bridgeProgram));

  // Listens on the saved port with a new token unless already listening, then writes the bridge and the address
  // file. A failed listen keeps its reason, removes the address file and rejects with that reason.
  async function listen(): Promise<void> {
    const cfg = await ensureConnectorAddress(dir, await loadOrCreateConfig(dir));
    const fresh = !listening();
    if (fresh) {
      server = undefined;
      let made: ConnectorServer | undefined;
      // A server that stops on its own takes the address file with it, at once and before anything else runs.
      const onStopped = () => {
        if (made === undefined || server !== made) return;
        server = undefined;
        rmSync(join(dir, BRIDGE_ADDRESS_FILE), { force: true });
      };
      const token = randomBytes(32).toString("hex");
      await updateConfig(dir, (saved) => ({ ...saved, connectorToken: token }));
      try {
        made = await startConnectorServer({ commands: deps.commands, port: cfg.connectorPort, token, onStopped,
          ...(deps.microapps ? { microapps: deps.microapps } : {}), ...(deps.drafts ? { drafts: deps.drafts } : {}) });
        server = made;
      } catch (error) {
        await writeBridgeAddress(dir, null);
        reason = (error as NodeJS.ErrnoException).code === "EADDRINUSE"
          ? `Lobby could not listen on its connector port ${cfg.connectorPort}: another program is using it.`
          : NOT_LISTENING;
        throw new Error(reason);
      }
      reason = undefined;
    }
    const current = server!;
    try {
      await bridge();
      await writeBridgeAddress(dir, current.url());
    } catch (error) {
      // Without a bridge or its address no call can come in, so nothing goes on listening and status says why. A server
      // that was already in use keeps both as they were.
      if (fresh) {
        reason = error instanceof Error && error.message === NO_BRIDGE_PROGRAM ? NO_BRIDGE_PROGRAM : NOT_LISTENING;
        await stop().catch(() => {});
      }
      throw error;
    }
    // The server may have stopped on its own while the files were written: then no address is left behind.
    if (server !== current || current.stopped()) {
      await writeBridgeAddress(dir, null);
      throw new Error(NOT_LISTENING);
    }
  }

  async function stop(): Promise<void> {
    const closing = server;
    server = undefined;
    try {
      await writeBridgeAddress(dir, null);
    } finally {
      await closing?.close();
    }
  }

  return {
    status(id) {
      return serial(async () => {
        const on = (await switchedOn()).includes(id);
        const status: AgentStatus = { on, reachable: on && listening(), covers: "terminal", installed: await deps.installed(id) };
        if (!status.reachable && reason !== undefined) status.reason = reason;
        return status;
      });
    },

    plan(id) {
      return serial(async () => installerFor(id).plan());
    },

    connect(id) {
      return serial(async () => {
        const installer = installerFor(id);
        if (!(await deps.installed(id))) throw new Error(NOT_INSTALLED);
        try {
          await listen();
          await installer.install();
        } catch (error) {
          // With no other switch on, nothing is left listening and no address is left behind.
          if ((await switchedOn()).length === 0) await stop();
          throw error;
        }
        await updateConfig(dir, (saved) => {
          const agentOn = saved.agentOn ?? [];
          return agentOn.includes(id) ? saved : { ...saved, agentOn: [...agentOn, id] };
        });
      });
    },

    disconnect(id) {
      return serial(async () => {
        const installer = installerFor(id);
        let removed = true;
        try {
          await installer.remove();
        } catch {
          removed = false;
        }
        const saved = await updateConfig(dir, (current) => ({ ...current, agentOn: (current.agentOn ?? []).filter((on) => on !== id) }));
        if (saved.agentOn!.length === 0) await stop();
        if (!removed) throw new Error(installer.byHand);
      });
    },

    start() {
      return serial(async () => {
        // An address file left by an earlier run, which may have crashed, never outlives it.
        await writeBridgeAddress(dir, null);
        if ((await switchedOn()).length === 0) return;
        // A failed listen is kept for status: Lobby's start never fails because the port is taken.
        try {
          await listen();
        } catch (error) {
          if (reason === undefined) throw error;
        }
      });
    },

    close() {
      return serial(stop);
    },

    // Called by the caller on every change to the list; nothing here watches the switches. With no harness switch
    // on, no bridge is in use, and the next listen writes the list as it is then.
    refreshTools() {
      return serial(async () => {
        if ((await switchedOn()).length === 0) return;
        await bridge();
      });
    },
  };
}
