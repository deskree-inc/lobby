// Notifications a microapp shows, and the wakes of a microapp that runs on its own (ADR 0068).
//
// A notification is shown under the notifications switch, read at each call, with the microapp's name as its title so
// the person always knows whose words they are: the microapp gives only a line and a body, both plain text, and a click
// opens its page. At most NOTIFY_PER_10_MIN in ten minutes from one microapp; the rest are refused.
//
// A wake is for a microapp whose lobby.json declares "wake": { "every": n } and whose background switch is on. Every n
// minutes its open widget or page is told; with neither open, its page is loaded unseen for WAKE_KEEP_MS, told once it
// has loaded, and then let go.

export const NOTIFY_PER_10_MIN = 6;
export const NOTIFY_TITLE_MAX = 80;
export const NOTIFY_BODY_MAX = 240;
export const WAKE_KEEP_MS = 60_000;

export type NotifyResult = { ok: true } | { ok: false; reason: string };

const OFF = "Notifications are switched off for this microapp.";
const BAD = "A notification needs a title of 1 to 80 characters and, if any, a body of at most 240.";
const TOO_MANY = "This microapp showed too many notifications in the last ten minutes.";

export interface Notifier { notify(id: string, req: unknown): NotifyResult }

export function createNotifier(deps: {
  allowed(id: string): boolean;
  nameOf(id: string): string | undefined;
  show(n: { title: string; subtitle: string; body: string; onClick(): void }): void;
  openPage(id: string): void;
  now(): number;
}): Notifier {
  const shown = new Map<string, number[]>();
  return {
    notify(id, req) {
      if (!deps.allowed(id)) return { ok: false, reason: OFF };
      const name = deps.nameOf(id);
      if (name === undefined) return { ok: false, reason: OFF };
      if (typeof req !== "object" || req === null || Array.isArray(req)) return { ok: false, reason: BAD };
      const { title, body } = req as { title?: unknown; body?: unknown };
      if (typeof title !== "string" || title.trim() === "" || title.length > NOTIFY_TITLE_MAX) return { ok: false, reason: BAD };
      if (body !== undefined && (typeof body !== "string" || body.length > NOTIFY_BODY_MAX)) return { ok: false, reason: BAD };
      const now = deps.now();
      const recent = (shown.get(id) ?? []).filter((t) => now - t < 10 * 60_000);
      if (recent.length >= NOTIFY_PER_10_MIN) {
        shown.set(id, recent);
        return { ok: false, reason: TOO_MANY };
      }
      recent.push(now);
      shown.set(id, recent);
      // One line each: a line break in the microapp's text never makes a second line that looks like Lobby's.
      const line = (text: string) => text.replace(/\s+/g, " ").trim();
      deps.show({ title: name, subtitle: line(title), body: line(body ?? ""), onClick: () => deps.openPage(id) });
      return { ok: true };
    },
  };
}

export interface Waker { tick(): void; stop(): void }

// tick runs once a minute; a microapp's first wake comes n minutes after Lobby started or its switch went on.
export function createWaker(deps: {
  list(): { id: string; every: number }[];                 // the installed microapps that declare a wake
  allowed(id: string): boolean;                            // the background switch
  openFrames(id: string): { send(channel: string): void }[];   // its widget and full page, when open
  keep(id: string): void;
  release(id: string): void;
  keptFrame(id: string): { send(channel: string): void } | undefined;   // its page loaded unseen, once loaded
  channel: string;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}): Waker {
  const last = new Map<string, number>();
  const timers = new Set<unknown>();
  const later = (fn: () => void, ms: number) => {
    const t = deps.setTimer(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
  };

  const wake = (id: string) => {
    const open = deps.openFrames(id);
    if (open.length > 0) {
      for (const f of open) {
        try {
          f.send(deps.channel);
        } catch {
          // A frame that went away is not woken.
        }
      }
      return;
    }
    deps.keep(id);
    let told = false;
    let seen = 0;
    // Told once its page has loaded, looked for every second while it is kept: the second look that finds it, so its
    // scripts have had a second to add their listener after its document committed.
    const look = (left: number) => {
      const frame = deps.keptFrame(id);
      seen = frame === undefined ? 0 : seen + 1;
      if (frame !== undefined && seen >= 2 && !told) {
        told = true;
        try {
          frame.send(deps.channel);
        } catch {
          // A page that went away is not woken.
        }
      }
      if (left > 0 && !told) later(() => look(left - 1_000), 1_000);
    };
    later(() => look(WAKE_KEEP_MS - 1_000), 1_000);
    later(() => deps.release(id), WAKE_KEEP_MS);
  };

  return {
    tick() {
      const now = deps.now();
      for (const { id, every } of deps.list()) {
        if (!deps.allowed(id)) {
          last.delete(id);
          continue;
        }
        const at = last.get(id);
        if (at === undefined) {
          last.set(id, now);
          continue;
        }
        if (now - at < every * 60_000) continue;
        last.set(id, now);
        wake(id);
      }
    },
    stop() {
      for (const t of timers) deps.clearTimer(t);
      timers.clear();
    },
  };
}
