// What two computers of a desk say to each other (ADR 0095): one JSON object a line, inside a TLS connection. Each
// line is read field by field here, and one that is not exactly a message known here ends the connection.
import { isKey } from "./keys";
import { isSide, type Side } from "./layout";

export type Os = "mac" | "windows" | "linux";
export type ClipKind = "text" | "image";
export type Message =
  | { t: "pair"; v: 1; name: string; os: Os }                                              // the joining computer, once, under the code
  | { t: "paired"; desk: string; id: string; key: string; name: string; os: Os }           // the answer, once
  | { t: "hello"; v: 1; name: string; os: Os }
  | { t: "ping" }
  | { t: "enter"; side: Side; at: number }                                                 // the pointer comes in at this side, 0 to 1 along it
  | { t: "leave" }
  | { t: "hit"; side: Side; at: number }                                                   // the pointer pushes against this side
  | { t: "m"; x: number; y: number }
  | { t: "b"; n: number; d: boolean }
  | { t: "w"; x: number; y: number }
  | { t: "k"; c: number; s: 0 | 1 | 2 }                                                    // up, down, repeat
  | { t: "able"; ok: boolean }                                                             // whether the joining computer can be controlled now
  | { t: "clip"; n: number; kind: ClipKind; part: number; of: number; data: string };

export const MAX_LINE = 96 * 1024;
export const CLIP_PART = 48 * 1024;                            // base64 characters in a part
export const MAX_CLIP = 8 * 1024 * 1024;                       // bytes of one clipboard
export const MAX_PARTS = Math.ceil((MAX_CLIP * 4) / 3 / CLIP_PART) + 1;

const ID = /^[0-9a-f]{16}$/u;
const KEY = /^[0-9a-f]{64}$/u;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;
export const isId = (v: unknown): v is string => typeof v === "string" && ID.test(v);
export const isSecret = (v: unknown): v is string => typeof v === "string" && KEY.test(v);
export const isOs = (v: unknown): v is Os => v === "mac" || v === "windows" || v === "linux";
const within = (v: unknown, most: number): v is number => typeof v === "number" && Number.isInteger(v) && Math.abs(v) <= most;
const isShare = (v: unknown): v is number => typeof v === "number" && v >= 0 && v <= 1;

// A computer's name is another person's words at most: one short line with nothing that does not print.
export function cleanName(name: unknown): string {
  if (typeof name !== "string") return "A computer";
  const clean = name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").replace(/\s+/gu, " ").trim().slice(0, 60).trim();
  return clean === "" ? "A computer" : clean;
}

export function readMessage(line: string): Message | undefined {
  let m: Record<string, unknown>;
  try {
    const raw: unknown = JSON.parse(line);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
    m = raw as Record<string, unknown>;
  } catch {
    return undefined;
  }
  switch (m.t) {
    case "pair":
    case "hello":
      return m.v === 1 && isOs(m.os) ? { t: m.t, v: 1, name: cleanName(m.name), os: m.os } : undefined;
    case "paired":
      return isId(m.desk) && isId(m.id) && isSecret(m.key) && isOs(m.os) ? { t: "paired", desk: m.desk, id: m.id, key: m.key, name: cleanName(m.name), os: m.os } : undefined;
    case "ping":
    case "leave":
      return { t: m.t };
    case "enter":
    case "hit":
      return isSide(m.side) && isShare(m.at) ? { t: m.t, side: m.side, at: m.at } : undefined;
    case "m":
    case "w":
      return within(m.x, 100_000) && within(m.y, 100_000) ? { t: m.t, x: m.x, y: m.y } : undefined;
    case "b":
      return within(m.n, 5) && m.n >= 1 && typeof m.d === "boolean" ? { t: "b", n: m.n, d: m.d } : undefined;
    case "k":
      return isKey(m.c) && (m.s === 0 || m.s === 1 || m.s === 2) ? { t: "k", c: m.c, s: m.s } : undefined;
    case "able":
      return typeof m.ok === "boolean" ? { t: "able", ok: m.ok } : undefined;
    case "clip":
      return within(m.n, Number.MAX_SAFE_INTEGER) && (m.kind === "text" || m.kind === "image") && within(m.of, MAX_PARTS) && m.of >= 1
        && within(m.part, MAX_PARTS) && m.part >= 0 && m.part < m.of && typeof m.data === "string" && m.data.length <= CLIP_PART && BASE64.test(m.data)
        ? { t: "clip", n: m.n, kind: m.kind, part: m.part, of: m.of, data: m.data } : undefined;
    default:
      return undefined;
  }
}

// Bytes in, whole lines out. False once a line is longer than any message.
export function lineReader(onLine: (line: string) => void): (chunk: Buffer) => boolean {
  let held: Buffer[] = [];
  let size = 0;
  return (chunk) => {
    let from = 0;
    for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, from)) {
      const line = Buffer.concat([...held, chunk.subarray(from, at)]);
      held = [];
      size = 0;
      from = at + 1;
      if (line.length > MAX_LINE) return false;
      onLine(line.toString("utf8"));
    }
    if (from < chunk.length) {
      held.push(chunk.subarray(from));
      size += chunk.length - from;
    }
    return size <= MAX_LINE;
  };
}
