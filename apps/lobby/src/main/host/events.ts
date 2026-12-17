// Events between microapps (ADR 0068). A microapp publishes only an event its own manifest's "events" lists, and an
// event reaches another microapp only when that one's manifest names the publisher and the event under "uses", and
// its uses:<publisher> switch is on, read at the moment of each publish. The publisher's own frames hear its events
// too, so its widget and its page stay in step. Nothing in an event names the session, a path or a frame: a listener
// is told the publisher's id, the event's name and the JSON value, and that value is the publisher's words.
import type { WebFrameMain } from "electron";
import type { JsonValue } from "../../shared/library";
import type { Microapp } from "../microapps/manifest";

export const EVENT_MAX_BYTES = 64 * 1024;
// At most this many events a microapp may publish in one second; the rest are refused, so a loop in one app cannot
// flood every other.
export const EVENT_RATE_PER_SECOND = 20;

export type PublishResult = { ok: true } | { ok: false; reason: string };
export interface EventMessage { from: string; event: string; data: JsonValue }

const NOT_DECLARED = "This microapp's lobby.json does not list that event under \"events\".";
const TOO_LARGE = "The event's value is over 64 KB.";
const TOO_FAST = "This microapp published too many events in the last second.";
const NOT_JSON = "The value is not JSON.";

export interface EventBus { publish(from: string, event: unknown, data: unknown): PublishResult }

export function createEventBus(deps: {
  manifests(): Microapp[];                                        // every installed microapp
  manifestOf(id: string): Microapp | undefined;
  grantedUse(id: string, other: string): boolean;                 // the uses:<other> switch of id
  frames(): WebFrameMain[];                                        // every frame a microapp runs in: widgets, pages, host and background pages
  microappOf(frame: WebFrameMain): string | undefined;
  send(frame: WebFrameMain, message: EventMessage): void;
  isJson(value: unknown): value is JsonValue;
  now(): number;
}): EventBus {
  const recent = new Map<string, number[]>();

  // The microapps that hear this publisher's event: the publisher itself, and each that names it under uses with the
  // event, and has that switch on.
  const listeners = (from: string, event: string): Set<string> => {
    const ids = new Set([from]);
    for (const m of deps.manifests()) {
      if (m.id === from) continue;
      const use = m.uses?.find((u) => u.microapp === from);
      if (use?.events?.includes(event) === true && deps.grantedUse(m.id, from)) ids.add(m.id);
    }
    return ids;
  };

  return {
    publish(from, event, data) {
      if (typeof event !== "string" || deps.manifestOf(from)?.events?.includes(event) !== true) return { ok: false, reason: NOT_DECLARED };
      if (!deps.isJson(data)) return { ok: false, reason: NOT_JSON };
      if (Buffer.byteLength(JSON.stringify(data), "utf8") > EVENT_MAX_BYTES) return { ok: false, reason: TOO_LARGE };
      const now = deps.now();
      const times = (recent.get(from) ?? []).filter((t) => now - t < 1000);
      if (times.length >= EVENT_RATE_PER_SECOND) {
        recent.set(from, times);
        return { ok: false, reason: TOO_FAST };
      }
      times.push(now);
      recent.set(from, times);
      const to = listeners(from, event);
      const message: EventMessage = { from, event, data };
      for (const frame of deps.frames()) {
        try {
          const id = deps.microappOf(frame);
          if (id !== undefined && to.has(id)) deps.send(frame, message);
        } catch {
          // A frame that went away never stops the send to the others.
        }
      }
      return { ok: true };
    },
  };
}
