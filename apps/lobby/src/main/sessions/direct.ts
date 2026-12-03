// One pair's path (stage 4 Task 97): the relay first, then one direct attempt, then direct once the transport says so,
// and back to the relay when it fails, closes, takes too long or goes quiet. A pair makes one attempt only; a new one
// needs that participant to pair again. What an attempt holds is bounded: its signals are counted, and the reliable
// frames sent direct are remembered only until acknowledged, each at most once. The transport page's report of direct
// is not trusted on its own: a reliable frame sent direct with no acknowledgement for UNANSWERED_MS ends the attempt,
// and so does a frame from the other end that still comes by the relay that long after the pair went direct, since an
// end that is direct sends nothing there. No Electron.

export const ATTEMPT_MS = 10_000;                                // for a connect to become direct
export const UNANSWERED_MS = 3_000;                              // for a reliable frame sent direct to be acknowledged
export const MAX_SIGNALS = 64;                                   // each way, in one attempt
export type PathState = "relay" | "trying" | "direct";

export interface DirectPath {
  readonly state: PathState;
  begin(): boolean;                                              // relay to trying, once per pairing; the attempt's timer starts
  reached(): boolean;                                            // trying to direct
  fall(): boolean;                                               // trying or direct to relay; false when already there
  signal(way: "out" | "in"): boolean;                            // counts one; false once over the cap
  sent(counter: number, at: number): void;                       // a reliable frame went direct
  acked(n: number): void;                                        // everything up to n is acknowledged
  relayed(at: number): boolean;                                  // a frame came by the relay: true when the other end is back there
}

export function directPath(deps: {
  now(): number;
  later(ms: number, cb: () => void): () => void;                 // the cancel
  lost(): void;                                                  // the attempt timed out, or what went direct was never answered
}): DirectPath {
  let state: PathState = "relay";
  let tried = false;
  let since = 0;                                                 // when the pair went direct
  let stopTimer: (() => void) | undefined;
  const signals = { out: 0, in: 0 };
  const unanswered: { counter: number; at: number }[] = [];      // in counter order, each counter once

  const stop = () => {
    stopTimer?.();
    stopTimer = undefined;
  };
  const lose = () => {
    stopTimer = undefined;
    deps.lost();
  };
  // The oldest frame still unanswered sets the timer, from when it went.
  const watch = () => {
    stop();
    if (state === "direct" && unanswered.length > 0) stopTimer = deps.later(Math.max(0, unanswered[0].at + UNANSWERED_MS - deps.now()), lose);
  };

  return {
    get state() {
      return state;
    },
    begin() {
      if (tried || state !== "relay") return false;
      tried = true;
      state = "trying";
      stopTimer = deps.later(ATTEMPT_MS, lose);
      return true;
    },
    reached() {
      if (state !== "trying") return false;
      state = "direct";
      since = deps.now();
      stop();
      return true;
    },
    fall() {
      if (state === "relay") return false;
      state = "relay";
      stop();
      unanswered.length = 0;
      return true;
    },
    signal(way) {
      return ++signals[way] <= MAX_SIGNALS;
    },
    sent(counter, at) {
      if (state !== "direct" || (unanswered.length > 0 && unanswered[unanswered.length - 1].counter >= counter)) return;
      unanswered.push({ counter, at });
      if (unanswered.length === 1) watch();
    },
    acked(n) {
      if (unanswered.length === 0 || unanswered[0].counter > n) return;
      while (unanswered.length > 0 && unanswered[0].counter <= n) unanswered.shift();
      watch();
    },
    // Frames sent before the other end went direct may still be on their way for a moment; later ones mean it is not.
    relayed(at) {
      return state === "direct" && at - since >= UNANSWERED_MS;
    },
  };
}
