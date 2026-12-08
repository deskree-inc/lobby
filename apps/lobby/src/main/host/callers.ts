// The one way a call from a page is registered. Each channel is for one kind of caller, and the caller is
// worked out from the frame that sent the call, never from anything the page says.
import { ipcMain, type WebFrameMain } from "electron";

export type Caller = { kind: "board" } | { kind: "microapp"; id: string } | { kind: "settings" } | { kind: "tasks" } | { kind: "transport" };
export interface CallerCheck { of(frame: WebFrameMain | null): Caller | null }
export interface CallerSources {
  isBoard(frame: WebFrameMain): boolean;
  microappOf(frame: WebFrameMain): string | undefined;   // a widget's frame, or the main frame of a full page, a background page or a host page
  isSettings(frame: WebFrameMain): boolean;              // the settings view's main frame, by its recorded token
  isTasks(frame: WebFrameMain): boolean;                 // the task view's main frame, by its recorded token (Task 13)
  isTransport(frame: WebFrameMain): boolean;             // the direct connections' page's main frame, by its recorded token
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
      if (sources.isTransport(frame)) return { kind: "transport" };
      return null;
    },
  };
}

export function handleFor<K extends Caller["kind"]>(kind: K, channel: string, check: CallerCheck,
  fn: (caller: Extract<Caller, { kind: K }>, ...args: unknown[]) => unknown): void {
  handleFrameFor(kind, channel, check, (caller, _frame, ...args) => fn(caller, ...args));
}

// The same check, for a call that must also know the frame it came from: fn gets the frame that passed it.
export function handleFrameFor<K extends Caller["kind"]>(kind: K, channel: string, check: CallerCheck,
  fn: (caller: Extract<Caller, { kind: K }>, frame: WebFrameMain, ...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, (event, ...args) => {
    let frame: WebFrameMain | null = null;
    let caller: Caller | null;
    try {
      frame = event.senderFrame;
      caller = check.of(frame);
    } catch {
      caller = null;
    }
    if (frame === null || caller === null || caller.kind !== kind) throw new Error("This call is not allowed from this page.");
    return fn(caller as Extract<Caller, { kind: K }>, frame, ...args);
  });
}
