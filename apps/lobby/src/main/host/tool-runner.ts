// A tool call sent to one microapp frame, answered only by that frame. The frame is known by its place in the
// tree and its document's token, recorded when the call is sent, never by the address it reports or anything the
// page says. The value a frame sends is passed on exactly as sent, for the registry to check: the runner converts
// nothing, and has no timer of its own (the registry's timeout reaches it through the signal). Every error here is
// a fixed sentence that repeats no input, no result and no error's text.
import { randomUUID } from "node:crypto";
import type { WebFrameMain } from "electron";
import type { ToolRunner } from "../microapps/tools";

export interface ToolFrames { frameFor(id: string): Promise<WebFrameMain | undefined> }   // Task 47 gives widgets, Task 48 adds pages and background loads

type Outcome = { ok: true; value: unknown } | { ok: false };

interface Pending {
  id: string;
  node: number;
  token: string;
  settle(outcome: Outcome): void;
}

const NO_FRAME = "The microapp has no frame to run the tool.";
const STOPPED = "The tool call was stopped.";
const FAILED = "The tool failed.";

export function frameToolRunner(deps: { frames: ToolFrames; identity: { microappOf(frame: WebFrameMain): string | undefined };
  send(frame: WebFrameMain, requestId: string, tool: string, input: unknown): void }): ToolRunner & {
  reply(from: WebFrameMain, requestId: string, outcome: { ok: true; value: unknown } | { ok: false }): void;
} {
  const pending = new Map<string, Pending>();

  return {
    async run(id, tool, input, signal) {
      let frame: WebFrameMain | undefined;
      try {
        frame = await deps.frames.frameFor(id);
      } catch {
        throw new Error(NO_FRAME);
      }
      // An abort before the frame was found, or while it was awaited, never reaches the frame.
      if (signal.aborted) throw new Error(STOPPED);
      if (frame === undefined) throw new Error(NO_FRAME);
      let node: number;
      let token: string;
      try {
        if (deps.identity.microappOf(frame) !== id) throw new Error(NO_FRAME);
        node = frame.frameTreeNodeId;
        token = frame.frameToken;
      } catch {
        // A frame that is gone, or that no longer names this microapp, is not sent the call.
        throw new Error(NO_FRAME);
      }
      const target = frame;
      const requestId = randomUUID();
      return new Promise((resolve, reject) => {
        const onAbort = () => settle({ ok: false }, STOPPED);
        // The one way a call ends: it leaves the pending set and stops listening for the abort first.
        const settle = (outcome: Outcome, reason = FAILED) => {
          pending.delete(requestId);
          signal.removeEventListener("abort", onAbort);
          if (outcome.ok) resolve(outcome.value);
          else reject(new Error(reason));
        };
        pending.set(requestId, { id, node, token, settle });
        signal.addEventListener("abort", onAbort);
        try {
          deps.send(target, requestId, tool, input);
        } catch {
          settle({ ok: false });
        }
      });
    },

    // Settles a call only from the frame it was sent to, while that frame still names the call's microapp. Any
    // other reply is dropped without a word, and a reply never throws.
    reply(from, requestId, outcome) {
      let call: Pending | undefined;
      let answer: Outcome;
      try {
        call = pending.get(requestId);
        if (call === undefined) return;
        if (from.frameTreeNodeId !== call.node || from.frameToken !== call.token) return;
        if (deps.identity.microappOf(from) !== call.id) return;
        answer = outcome.ok === true ? { ok: true, value: outcome.value } : { ok: false };
      } catch {
        return;
      }
      call.settle(answer);
    },
  };
}
