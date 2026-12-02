// The one way a call from a page is registered. Each channel is for one kind of caller, and the caller is
// worked out from the frame that sent the call, never from anything the page says.
import { ipcMain, type WebFrameMain } from "electron";

export type Caller = { kind: "board" } | { kind: "microapp"; id: string } | { kind: "settings" } | { kind: "tasks" };
export interface CallerCheck { of(frame: WebFrameMain | null): Caller | null }
export interface CallerSources {
  isBoard(frame: WebFrameMain): boolean;
  microappOf(frame: WebFrameMain): string | undefined;   // a widget's frame; from Task 26 also a full page
  isSettings(frame: WebFrameMain): boolean;              // the settings view's main frame, by its recorded token
  isTasks(frame: WebFrameMain): boolean;                 // always false until Task 13 of the stage 1-2 plan
}

export function callerCheck(sources: CallerSources): CallerCheck {
  return {
    of(frame) {
      if (frame === null) return null;
      if (sources.isBoard(frame)) return { kind: "board" };
      const id = sources.microappOf(frame);
      if (id !== undefined) return { kind: "microapp", id };
      if (sources.isSettings(frame)) return { kind: "settings" };
      if (sources.isTasks(frame)) return { kind: "tasks" };
      return null;
    },
  };
}

export function handleFor<K extends Caller["kind"]>(kind: K, channel: string, check: CallerCheck,
  fn: (caller: Extract<Caller, { kind: K }>, ...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, (event, ...args) => {
    let caller: Caller | null;
    try {
      caller = check.of(event.senderFrame);
    } catch {
      caller = null;
    }
    if (caller === null || caller.kind !== kind) throw new Error("This call is not allowed from this page.");
    return fn(caller as Extract<Caller, { kind: K }>, ...args);
  });
}
