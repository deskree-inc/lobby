import { describe, expect, it, vi } from "vitest";
import type { Signal } from "../../main/host/transport";
import { MAX_BUFFERED_BYTES, MAX_UNANSWERED_BYTES, runTransport, type TransportApi } from "./transport";

// Stand-ins for the engine's peer connection and data channels. A channel's sent bytes are never drained, as with a
// peer that never reads.
class FakeChannel {
  readyState: RTCDataChannelState = "connecting";
  bufferedAmount = 0;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  sent: Uint8Array[] = [];
  constructor(public label: string, public options?: RTCDataChannelInit) {}
  send(data: Uint8Array): void {
    this.sent.push(data);
    this.bufferedAmount += data.byteLength;
  }
  close(): void { this.readyState = "closed"; }
  open(): void {
    this.readyState = "open";
    this.onopen?.();
  }
}

class FakePeerConnection {
  channels: FakeChannel[] = [];
  closed = false;
  connectionState: RTCPeerConnectionState = "new";
  local: unknown[] = [];
  remote: unknown[] = [];
  candidates: unknown[] = [];
  onicecandidate: ((event: { candidate: unknown }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ondatachannel: ((event: { channel: FakeChannel }) => void) | null = null;
  constructor(public config: RTCConfiguration) {}
  createDataChannel(label: string, options?: RTCDataChannelInit): FakeChannel {
    const channel = new FakeChannel(label, options);
    this.channels.push(channel);
    return channel;
  }
  async createOffer() { return { type: "offer", sdp: "offer sdp" }; }
  async createAnswer() { return { type: "answer", sdp: "answer sdp" }; }
  async setLocalDescription(d: unknown) { this.local.push(d); }
  async setRemoteDescription(d: unknown) { this.remote.push(d); }
  async addIceCandidate(c: unknown) { this.candidates.push(c); }
  close(): void { this.closed = true; }
}

const SESSION = "0123456789abcdef0123456789abcdef";

// The page run against a stand-in preload. Its data call is answered only when the test says so.
function start() {
  const calls: Partial<{ [K in keyof TransportApi]: Parameters<TransportApi[K]>[0] }> = {};
  const pcs: FakePeerConnection[] = [];
  const signals: unknown[][] = [];
  const states: unknown[][] = [];
  const data: unknown[][] = [];
  const answers: (() => void)[] = [];
  const api: TransportApi = {
    onConnect: (cb) => { calls.onConnect = cb; },
    onSignal: (cb) => { calls.onSignal = cb; },
    onSend: (cb) => { calls.onSend = cb; },
    onClose: (cb) => { calls.onClose = cb; },
    ready: vi.fn(),
    signal: (...args) => { signals.push(args); },
    state: (...args) => { states.push(args); },
    data: (...args) => {
      data.push(args);
      return new Promise((resolve) => answers.push(() => resolve(undefined)));
    },
  };
  runTransport(api, (config) => {
    const pc = new FakePeerConnection(config);
    pcs.push(pc);
    return pc as unknown as RTCPeerConnection;
  });
  expect(api.ready).toHaveBeenCalledTimes(1);
  return { page: calls as Required<typeof calls>, pcs, signals, states, data, answers };
}

// Lets the page's chained signal work run.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// A caller to peer 1 whose two channels are open.
async function direct() {
  const run = start();
  run.page.onConnect(SESSION, 1, "caller", "");
  await settle();
  const pc = run.pcs[0]!;
  const [reliable, fast] = pc.channels as [FakeChannel, FakeChannel];
  reliable.open();
  fast.open();
  expect(run.states).toEqual([[SESSION, 1, "direct"]]);
  return { ...run, pc, reliable, fast };
}

describe("transport page", () => {
  it("the caller makes both channels before its offer, with the discovery address or with none", async () => {
    const { page, pcs, signals } = start();
    page.onConnect(SESSION, 1, "caller", "");
    page.onConnect(SESSION, 2, "caller", undefined);
    page.onConnect(SESSION, 3, "caller", "the discovery address");
    expect(pcs.map((pc) => pc.config)).toEqual([{ iceServers: [] }, { iceServers: [] }, { iceServers: [{ urls: "the discovery address" }] }]);
    const pc = pcs[0]!;
    expect(pc.channels.map((c) => [c.label, c.options, c.binaryType])).toEqual([
      ["reliable", { ordered: true }, "arraybuffer"],
      ["fast", { ordered: false, maxRetransmits: 0 }, "arraybuffer"],
    ]);
    await settle();
    expect(signals[0]).toEqual([SESSION, 1, { t: "offer", sdp: "offer sdp" }]);
    expect(pc.local).toEqual([{ type: "offer", sdp: "offer sdp" }]);

    // The end of candidates is not passed on; a candidate is, with its place.
    signals.length = 0;
    pc.onicecandidate!({ candidate: null });
    pc.onicecandidate!({ candidate: { candidate: "", sdpMid: "0", sdpMLineIndex: 0 } });
    pc.onicecandidate!({ candidate: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 } });
    expect(signals).toEqual([[SESSION, 1, { t: "candidate", candidate: "candidate:1", mid: "0", index: 0 }]]);

    const answer: Signal = { t: "answer", sdp: "answer sdp" };
    page.onSignal(SESSION, 1, answer);
    page.onSignal(SESSION, 1, { t: "candidate", candidate: "candidate:2", mid: null, index: null });
    await settle();
    expect(pc.remote).toEqual([{ type: "answer", sdp: "answer sdp" }]);
    expect(pc.candidates).toEqual([{ candidate: "candidate:2", sdpMid: null, sdpMLineIndex: null }]);
  });

  it("the callee answers, takes its channels by label, and reports direct once both are open", async () => {
    const { page, pcs, signals, states } = start();
    page.onConnect(SESSION, 0, "callee", "");
    const pc = pcs[0]!;
    expect(pc.channels).toEqual([]);
    page.onSignal(SESSION, 0, { t: "offer", sdp: "offer sdp" });
    await settle();
    expect(signals).toEqual([[SESSION, 0, { t: "answer", sdp: "answer sdp" }]]);
    expect(pc.local).toEqual([{ type: "answer", sdp: "answer sdp" }]);

    const reliable = new FakeChannel("reliable");
    const fast = new FakeChannel("fast");
    const stray = new FakeChannel("other");
    for (const channel of [reliable, stray, fast]) pc.ondatachannel!({ channel });
    expect(stray.readyState).toBe("closed");
    expect(reliable.binaryType).toBe("arraybuffer");
    reliable.open();
    expect(states).toEqual([]);
    fast.open();
    fast.onopen!();
    expect(states).toEqual([[SESSION, 0, "direct"]]);
  });

  it("bytes go out on the channel of their kind and come back with it", async () => {
    const { page, reliable, fast, data } = await direct();
    page.onSend(SESSION, 1, "fast", new Uint8Array([1]));
    page.onSend(SESSION, 1, "reliable", new Uint8Array([2]));
    page.onSend(SESSION, 2, "reliable", new Uint8Array([3]));
    expect(fast.sent).toEqual([new Uint8Array([1])]);
    expect(reliable.sent).toEqual([new Uint8Array([2])]);
    fast.onmessage!({ data: new Uint8Array([4]).buffer });
    fast.onmessage!({ data: "text is not carried" });
    expect(data).toEqual([[SESSION, 1, "fast", new Uint8Array([4])]]);
  });

  it("the other end closing is reported closed, a close from main reports nothing, and a failure is reported failed", async () => {
    const one = await direct();
    one.reliable.onclose!();
    one.fast.onclose!();
    expect(one.states.slice(1)).toEqual([[SESSION, 1, "closed"]]);
    expect(one.pc.closed).toBe(true);

    const two = await direct();
    two.page.onClose(SESSION);
    expect(two.pc.closed).toBe(true);
    two.reliable.onclose!();
    expect(two.states.slice(1)).toEqual([]);

    const three = await direct();
    three.pc.connectionState = "failed";
    three.pc.onconnectionstatechange!();
    expect(three.states.slice(1)).toEqual([[SESSION, 1, "failed"]]);
  });

  it("a peer that never reads cannot grow what the page buffers", async () => {
    const { page, reliable, fast, pc, states } = await direct();
    const message = new Uint8Array(64 * 1024);
    for (let i = 0; i < 100; i += 1) {
      page.onSend(SESSION, 1, "reliable", message);
      page.onSend(SESSION, 1, "fast", message);
    }
    // Each channel took what fits under the cap and no more; the next message failed the peer, and nothing after it
    // was sent.
    expect(reliable.bufferedAmount).toBeLessThanOrEqual(MAX_BUFFERED_BYTES);
    expect(reliable.sent).toHaveLength(MAX_BUFFERED_BYTES / message.byteLength);
    expect(fast.sent).toHaveLength(MAX_BUFFERED_BYTES / message.byteLength);
    expect(states.slice(1)).toEqual([[SESSION, 1, "failed"]]);
    expect(pc.closed).toBe(true);
  });

  it("a main process that does not answer cannot grow what waits on it", async () => {
    const { reliable, pc, states, data, answers } = await direct();
    const message = new Uint8Array(64 * 1024).buffer;
    const fits = MAX_UNANSWERED_BYTES / message.byteLength;
    for (let i = 0; i < fits; i += 1) reliable.onmessage!({ data: message });
    // Answered bytes no longer count.
    answers.shift()!();
    await settle();
    reliable.onmessage!({ data: message });
    expect(data).toHaveLength(fits + 1);
    expect(states.slice(1)).toEqual([]);

    // With nothing answered, the next message fails the peer and is not passed on, nor is any after it.
    for (let i = 0; i < 100; i += 1) reliable.onmessage!({ data: message });
    expect(data).toHaveLength(fits + 1);
    expect(states.slice(1)).toEqual([[SESSION, 1, "failed"]]);
    expect(pc.closed).toBe(true);
  });
});
