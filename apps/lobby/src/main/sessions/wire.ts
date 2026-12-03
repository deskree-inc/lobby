// The wire between Lobby and a relay (docs/relay/protocol.md): control messages as canonical JSON text frames, data as
// binary frames with a 5-byte header. Plain TypeScript with no import. The decoders give undefined for anything outside
// the specification and never throw; encodeData throws a RangeError rather than write a participant it cannot hold.

export const WIRE_VERSION = 1;
export type SessionId = string;                 // 32 lower-case hex characters, chosen by the host's Lobby
export type Participant = number;               // 0 is the host; the relay gives each guest the next number
export type Refusal = "no-session" | "session-full" | "address-limit" | "access-key" | "too-large" | "too-fast" | "version" | "not-host";
export interface RelayLimits { maxMessageBytes: number; bytesPerSecond: number }
export type ToRelay =
  | { t: "open"; v: 1; session: SessionId; token: string; accessKey?: string }   // token: 32 hex characters the client chose, for resume
  | { t: "join"; v: 1; session: SessionId; token: string }
  | { t: "resume"; v: 1; session: SessionId; token: string }
  | { t: "drop"; participant: Participant }     // the host only
  | { t: "leave" }
  | { t: "ping" };
export type FromRelay =
  | { t: "opened"; you: 0; limits: RelayLimits }
  | { t: "joined"; you: Participant; limits: RelayLimits }
  | { t: "resumed"; you: Participant; limits: RelayLimits }
  | { t: "arrived"; participant: Participant }  // to the host
  | { t: "left"; participant: Participant }     // to the host
  | { t: "ended"; reason: "host-left" | "dropped" | "idle" }
  | { t: "refused"; code: Refusal }
  | { t: "pong" };
export type Kind = "reliable" | "fast";

const MAX_PARTICIPANT = 0xffffffff;
const HEADER_BYTES = 5;
const REFUSALS: readonly string[] = ["no-session", "session-full", "address-limit", "access-key", "too-large", "too-fast", "version", "not-host"];
const REASONS: readonly string[] = ["host-left", "dropped", "idle"];

const isParticipant = (v: unknown, min: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= MAX_PARTICIPANT;
const isLimit = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1;
const hasExactly = (o: object, keys: string[]) => {
  const own = Object.keys(o);
  return own.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(o, k));
};
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// Keys in the order ToRelay lists them, so the text is canonical whatever order the object was built in.
export function encodeControl(m: ToRelay): string {
  switch (m.t) {
    case "open":
      return JSON.stringify(m.accessKey === undefined
        ? { t: m.t, v: m.v, session: m.session, token: m.token }
        : { t: m.t, v: m.v, session: m.session, token: m.token, accessKey: m.accessKey });
    case "join":
    case "resume":
      return JSON.stringify({ t: m.t, v: m.v, session: m.session, token: m.token });
    case "drop":
      return JSON.stringify({ t: m.t, participant: m.participant });
    case "leave":
    case "ping":
      return JSON.stringify({ t: m.t });
  }
}

function limitsOf(v: unknown): RelayLimits | undefined {
  if (!isObject(v) || !hasExactly(v, ["maxMessageBytes", "bytesPerSecond"])) return undefined;
  if (!isLimit(v.maxMessageBytes) || !isLimit(v.bytesPerSecond)) return undefined;
  return { maxMessageBytes: v.maxMessageBytes, bytesPerSecond: v.bytesPerSecond };
}

// Canonical text only: the shape is checked first, then encoding the result again must give back the very text handed
// in, so duplicate keys, whitespace, keys out of order, number forms such as 1.0 or -0 and escaped letters are refused.
export function decodeControl(text: string): FromRelay | undefined {
  const m = shapeOf(text);
  return m !== undefined && JSON.stringify(m) === text ? m : undefined;
}

function shapeOf(text: string): FromRelay | undefined {
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(m)) return undefined;
  switch (m.t) {
    case "opened":
    case "joined":
    case "resumed": {
      if (!hasExactly(m, ["t", "you", "limits"])) return undefined;
      const limits = limitsOf(m.limits);
      if (!limits) return undefined;
      if (m.t === "opened") return m.you === 0 ? { t: "opened", you: 0, limits } : undefined;
      if (!isParticipant(m.you, m.t === "joined" ? 1 : 0)) return undefined;
      return { t: m.t, you: m.you, limits };
    }
    case "arrived":
    case "left":
      if (!hasExactly(m, ["t", "participant"]) || !isParticipant(m.participant, 1)) return undefined;
      return { t: m.t, participant: m.participant };
    case "ended":
      if (!hasExactly(m, ["t", "reason"]) || typeof m.reason !== "string" || !REASONS.includes(m.reason)) return undefined;
      return { t: "ended", reason: m.reason as "host-left" | "dropped" | "idle" };
    case "refused":
      if (!hasExactly(m, ["t", "code"]) || typeof m.code !== "string" || !REFUSALS.includes(m.code)) return undefined;
      return { t: "refused", code: m.code as Refusal };
    case "pong":
      return hasExactly(m, ["t"]) ? { t: "pong" } : undefined;
    default:
      return undefined;
  }
}

export function encodeData(to: Participant, kind: Kind, sealed: Uint8Array): Uint8Array {
  if (!Number.isInteger(to) || to < 0 || to > MAX_PARTICIPANT) throw new RangeError("participant out of range");
  const frame = new Uint8Array(HEADER_BYTES + sealed.length);
  frame[0] = kind === "reliable" ? 1 : 2;
  new DataView(frame.buffer).setUint32(1, to);
  frame.set(sealed, HEADER_BYTES);
  return frame;
}

export function decodeData(frame: Uint8Array): { from: Participant; kind: Kind; sealed: Uint8Array } | undefined {
  if (frame.length < HEADER_BYTES || (frame[0] !== 1 && frame[0] !== 2)) return undefined;
  const from = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(1);
  return { from, kind: frame[0] === 1 ? "reliable" : "fast", sealed: frame.slice(HEADER_BYTES) };
}
