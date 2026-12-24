// The clipboard of a desk (ADR 0095): what was copied on the computer the pointer leaves goes with it to the one it
// enters. Cut into parts, so a large picture never holds up the mouse, and put together again here.
import { createHash } from "node:crypto";
import { CLIP_PART, MAX_CLIP, type ClipKind, type Message } from "./wire";

export interface Clip { kind: ClipKind; data: Buffer }
export interface Clipboard { read(): Promise<Clip | undefined>; write(clip: Clip): Promise<void> }
type Part = Extract<Message, { t: "clip" }>;

export const clipHash = (clip: Clip): string => createHash("sha256").update(clip.kind).update(clip.data).digest("hex");

export function clipParts(clip: Clip, n: number): Part[] {
  if (clip.data.length === 0 || clip.data.length > MAX_CLIP) return [];
  const text = clip.data.toString("base64");
  const of = Math.ceil(text.length / CLIP_PART);
  return Array.from({ length: of }, (_, part) => ({ t: "clip", n, kind: clip.kind, part, of, data: text.slice(part * CLIP_PART, (part + 1) * CLIP_PART) }));
}

// Parts come in order. One out of order drops what was held, and a new clipboard starts again from its part 0.
export function clipReader(onClip: (clip: Clip) => void): (part: Part) => void {
  let held: { n: number; kind: ClipKind; of: number; parts: string[] } | undefined;
  return (p) => {
    if (p.part === 0) held = { n: p.n, kind: p.kind, of: p.of, parts: [] };
    if (!held || held.n !== p.n || held.kind !== p.kind || held.of !== p.of || held.parts.length !== p.part) {
      held = undefined;
      return;
    }
    held.parts.push(p.data);
    if (held.parts.length < held.of) return;
    const data = Buffer.from(held.parts.join(""), "base64");
    const { kind } = held;
    held = undefined;
    if (data.length > 0 && data.length <= MAX_CLIP) onClip({ kind, data });
  };
}
