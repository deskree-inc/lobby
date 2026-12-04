// Lobby's own page for direct connections (Task 96). Nobody sees it. It holds one peer connection for each peer of a
// session, each with a `reliable` data channel, ordered, and a `fast` one, unordered with no retransmits, and carries
// only signals and the sealed bytes it is handed. With the discovery address empty it offers only the machine's own
// addresses, and it makes no connection outside a connect. What it holds is bounded both ways: a peer that does not
// read, or a main process that does not answer, fails that peer rather than grow what waits.
import type { Signal } from "../../main/host/transport";
import type { Kind } from "../../main/sessions/wire";

export interface TransportApi {
  onConnect(cb: (session: string, peer: number, as: "caller" | "callee", discovery: string | undefined) => void): void;
  onSignal(cb: (session: string, peer: number, s: Signal) => void): void;
  onSend(cb: (session: string, peer: number, kind: Kind, sealed: Uint8Array) => void): void;
  onClose(cb: (session: string, peer?: number) => void): void;
  ready(): void;
  signal(session: string, peer: number, s: Signal): void;
  data(session: string, peer: number, kind: Kind, sealed: Uint8Array): Promise<unknown>;
  state(session: string, peer: number, s: "direct" | "failed" | "closed"): void;
}

// What one data channel may hold unsent, and what may wait on the main process unanswered.
export const MAX_BUFFERED_BYTES = 1 << 20;
export const MAX_UNANSWERED_BYTES = 1 << 20;

interface Peer {
  session: string;
  peer: number;
  pc: RTCPeerConnection;
  channels: Partial<Record<Kind, RTCDataChannel>>;
  direct: boolean;
  chain: Promise<void>;                                    // the signals of this peer, applied one at a time, in order
}

export function runTransport(api: TransportApi, connection: (config: RTCConfiguration) => RTCPeerConnection): void {
  const peers = new Map<string, Peer>();
  const keyOf = (session: string, peer: number) => `${session}/${peer}`;
  let unanswered = 0;

  // Ends a peer's connection and forgets it, reporting s unless the main process asked for the close.
  const end = (p: Peer, s?: "failed" | "closed") => {
    const key = keyOf(p.session, p.peer);
    if (peers.get(key) !== p) return;
    peers.delete(key);
    p.pc.close();
    if (s !== undefined) api.state(p.session, p.peer, s);
  };

  const watch = (p: Peer, channel: RTCDataChannel) => {
    const kind = channel.label;
    if ((kind !== "reliable" && kind !== "fast") || p.channels[kind] !== undefined) {
      channel.close();
      return;
    }
    channel.binaryType = "arraybuffer";
    p.channels[kind] = channel;
    channel.onopen = () => {
      if (p.direct || p.channels.reliable?.readyState !== "open" || p.channels.fast?.readyState !== "open") return;
      p.direct = true;
      if (peers.get(keyOf(p.session, p.peer)) === p) api.state(p.session, p.peer, "direct");
    };
    // Closed without a close from here: the other end went.
    channel.onclose = () => end(p, "closed");
    channel.onmessage = (event: MessageEvent) => {
      if (!(event.data instanceof ArrayBuffer) || peers.get(keyOf(p.session, p.peer)) !== p) return;
      const bytes = event.data.byteLength;
      if (unanswered + bytes > MAX_UNANSWERED_BYTES) {
        end(p, "failed");
        return;
      }
      unanswered += bytes;
      const done = () => { unanswered -= bytes; };
      api.data(p.session, p.peer, kind, new Uint8Array(event.data)).then(done, done);
    };
  };

  // Each description is passed on before it is set, so every candidate it brings follows it to the other end.
  const apply = async (p: Peer, s: Signal) => {
    const { pc, session, peer } = p;
    if (s.t === "offer") {
      await pc.setRemoteDescription({ type: "offer", sdp: s.sdp });
      const answer = await pc.createAnswer();
      if (peers.get(keyOf(session, peer)) !== p) return;
      api.signal(session, peer, { t: "answer", sdp: answer.sdp ?? "" });
      await pc.setLocalDescription(answer);
    } else if (s.t === "answer") {
      await pc.setRemoteDescription({ type: "answer", sdp: s.sdp });
    } else if (s.t === "candidate") {
      // A candidate that does not apply is not the end of the connection.
      await pc.addIceCandidate({ candidate: s.candidate, sdpMid: s.mid, sdpMLineIndex: s.index }).catch(() => undefined);
    }
  };

  api.onConnect((session, peer, as, discovery) => {
    const key = keyOf(session, peer);
    if (peers.has(key)) return;
    const pc = connection({ iceServers: discovery === undefined || discovery === "" ? [] : [{ urls: discovery }] });
    const p: Peer = { session, peer, pc, channels: {}, direct: false, chain: Promise.resolve() };
    peers.set(key, p);
    pc.onicecandidate = (event) => {
      const c = event.candidate;
      // The empty end-of-candidates event is not passed on.
      if (c === null || c.candidate === "" || peers.get(key) !== p) return;
      api.signal(session, peer, { t: "candidate", candidate: c.candidate, mid: c.sdpMid, index: c.sdpMLineIndex });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") end(p, "failed");
    };
    if (as === "caller") {
      watch(p, pc.createDataChannel("reliable", { ordered: true }));
      watch(p, pc.createDataChannel("fast", { ordered: false, maxRetransmits: 0 }));
      p.chain = p.chain.then(async () => {
        const offer = await pc.createOffer();
        if (peers.get(key) !== p) return;
        api.signal(session, peer, { t: "offer", sdp: offer.sdp ?? "" });
        await pc.setLocalDescription(offer);
      }).catch(() => end(p, "failed"));
    } else {
      pc.ondatachannel = (event) => watch(p, event.channel);
    }
  });

  api.onSignal((session, peer, s) => {
    const p = peers.get(keyOf(session, peer));
    if (p === undefined) return;
    p.chain = p.chain.then(() => apply(p, s)).catch(() => end(p, "failed"));
  });

  api.onSend((session, peer, kind, sealed) => {
    const p = peers.get(keyOf(session, peer));
    const channel = p?.channels[kind];
    if (p === undefined || channel === undefined || channel.readyState !== "open") return;
    if (channel.bufferedAmount + sealed.byteLength > MAX_BUFFERED_BYTES) {
      end(p, "failed");
      return;
    }
    try {
      channel.send(sealed as Uint8Array<ArrayBuffer>);
    } catch {
      end(p, "failed");
    }
  });

  api.onClose((session, peer) => {
    for (const p of [...peers.values()]) if (p.session === session && (peer === undefined || p.peer === peer)) end(p);
  });

  api.ready();
}

const api = (globalThis as { lobbyTransport?: TransportApi }).lobbyTransport;
if (api !== undefined) runTransport(api, (config) => new RTCPeerConnection(config));
