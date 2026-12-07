// The relay's check, for the settings view's "Check again" (stage 4 Task 115), and nothing else calls it. One connection
// through the socket a session uses, so the certificate is checked as a session's is; one ping, which needs no place on
// the relay and carries nothing: no access key, invitation, session id or token. The first frame back settles it, and
// the socket is closed. Every reason is Lobby's own words, never the relay's text or its address, and nothing is logged.
import { refusalWords, type Socket } from "./relay-client";
import { decodeControl, encodeControl } from "./wire";

export type RelayCheck = { reachable: true; ms: number; at: string } | { reachable: false; reason: string; at: string };

// As long as boundedSocket allows for the upgrade; started first, so it settles a silent relay before that closes.
export const RELAY_CHECK_TIMEOUT_MS = 10_000;

// A close carries no detail but "not-accepted", so a refused address, a failed lookup and an untrusted certificate share
// one sentence.
const UNREACHABLE = "Lobby could not reach the relay, or could not trust its certificate.";
const NOT_ACCEPTED = "The relay sent something Lobby does not accept.";
const NO_ANSWER = "The relay did not answer in time.";

export function checkRelay(deps: {
  address: string; connect(url: string): Socket; now(): number; setTimer(ms: number, cb: () => void): () => void; timeoutMs: number;
}): Promise<RelayCheck> {
  return new Promise((resolve) => {
    const started = deps.now();
    let over = false;
    let sock: Socket | undefined;
    let cancel = () => {};

    // Settled once: the flag is set before the socket is closed, whose close calls back here at once.
    const settle = (answer: { reachable: true; ms: number } | { reachable: false; reason: string }) => {
      if (over) return;
      over = true;
      cancel();
      try {
        sock?.close();
      } catch {
        // the socket never throws; a stand-in that does changes nothing here
      }
      resolve({ ...answer, at: new Date(deps.now()).toISOString() });
    };
    const refuse = (reason: string) => settle({ reachable: false, reason });

    cancel = deps.setTimer(deps.timeoutMs, () => refuse(NO_ANSWER));
    let s: Socket;
    try {
      s = deps.connect(deps.address);
    } catch {
      return refuse(UNREACHABLE);
    }
    sock = s;
    s.on({
      open: () => {
        if (!over) s.send(encodeControl({ t: "ping" }));
      },
      message: (data) => {
        const m = typeof data === "string" ? decodeControl(data) : undefined;
        if (m?.t === "pong") return settle({ reachable: true, ms: Math.round(deps.now() - started) });
        refuse(m?.t === "refused" ? refusalWords(m.code) : NOT_ACCEPTED);
      },
      close: (reason) => refuse(reason === "not-accepted" ? NOT_ACCEPTED : UNREACHABLE),
    });
  });
}
