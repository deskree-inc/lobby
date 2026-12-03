import { join } from "node:path";
import { createTransport, type Signal } from "./host/transport";
import type { Kind, Participant, SessionId } from "./sessions/wire";

export type TransportEvent =
  | { e: "signal"; session: SessionId; peer: Participant; s: Signal }
  | { e: "data"; session: SessionId; peer: Participant; kind: Kind; sealed: number[] }
  | { e: "state"; session: SessionId; peer: Participant; s: "direct" | "failed" | "closed" };

// The end-to-end tests' hold on one transport, from the main process only: no channel, no preload and no page reaches
// it. A process has one transport, so while this is on the app makes no other and its sessions stay on the relay (Task
// 97). This makes that one, with the discovery address empty, and records what it reports until events() takes it. A
// packaged app never has it, whatever its environment holds.
export function testTransport(isPackaged: boolean, env: NodeJS.ProcessEnv): {
  connect(session: SessionId, peer: Participant, as: "caller" | "callee"): void;
  signal(session: SessionId, peer: Participant, s: Signal): void;
  send(session: SessionId, peer: Participant, kind: Kind, sealed: number[]): boolean;
  close(session: SessionId, peer?: Participant): void;
  events(): TransportEvent[];
} | undefined {
  if (isPackaged || env.LOBBY_E2E_TRANSPORT !== "1") return undefined;
  const transport = createTransport({ preload: join(__dirname, "../preload/transport.js"), discovery: () => "" });
  let recorded: TransportEvent[] = [];
  transport.on({
    signal: (session, peer, s) => recorded.push({ e: "signal", session, peer, s }),
    data: (session, peer, kind, sealed) => recorded.push({ e: "data", session, peer, kind, sealed: [...sealed] }),
    state: (session, peer, s) => recorded.push({ e: "state", session, peer, s }),
  });
  return {
    connect: (session, peer, as) => transport.connect(session, peer, as),
    signal: (session, peer, s) => transport.signal(session, peer, s),
    send: (session, peer, kind, sealed) => transport.send(session, peer, kind, Uint8Array.from(sealed)),
    close: (session, peer) => transport.close(session, peer),
    events() {
      const taken = recorded;
      recorded = [];
      return taken;
    },
  };
}
