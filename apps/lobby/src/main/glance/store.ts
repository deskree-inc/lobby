import type { HarnessId, SessionRecord } from "../../shared/types";
import { reduce, sweep, type GlanceEvent, type GlanceState } from "./state";

// Holds the glance state and changes it only through reduce and sweep.
export class GlanceStore {
  private state: GlanceState = new Map();
  // Every session Lobby started, kept after its record is gone so a late hook event cannot bring it back.
  private readonly lobbyKeys = new Set<string>();
  private readonly lastHookAt = new Map<HarnessId, number>();
  private sweeper: NodeJS.Timeout | undefined;

  constructor(private readonly opts: { now(): number; onChange(records: SessionRecord[]): void }) {}

  applyFromHooks(e: GlanceEvent): void {
    this.lastHookAt.set(e.harness, this.opts.now());
    const key = `${e.harness}:${e.sessionId}`;
    if (this.lobbyKeys.has(key) || this.state.get(key)?.origin === "lobby") return;
    this.state = reduce(this.state, e, "outside");
    this.opts.onChange(this.snapshot());
  }

  applyFromLobby(e: GlanceEvent): void {
    this.lobbyKeys.add(`${e.harness}:${e.sessionId}`);
    this.state = reduce(this.state, e, "lobby");
    this.opts.onChange(this.snapshot());
  }

  // Replaces the state with these records, as given, and notifies nobody: called once, at start.
  load(records: SessionRecord[]): void {
    this.state = new Map(records.map((r) => [r.key, r]));
  }

  lastHookEventAt(harness: HarnessId): number | undefined {
    return this.lastHookAt.get(harness);
  }

  startSweeping(everyMs = 60_000): void {
    clearInterval(this.sweeper);
    this.sweeper = setInterval(() => {
      const next = sweep(this.state, this.opts.now());
      // sweep always returns a new map, so look for a status that actually moved.
      for (const [key, r] of next) {
        if (this.state.get(key)?.status !== r.status) {
          this.state = next;
          this.opts.onChange(this.snapshot());
          return;
        }
      }
    }, everyMs);
    // Never the reason the process stays alive.
    this.sweeper.unref();
  }

  snapshot(): SessionRecord[] {
    return [...this.state.values()];
  }
}
