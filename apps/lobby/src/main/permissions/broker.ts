import type { PermissionAsk } from "../connectors/types";

type Pending = { ask: PermissionAsk; answer: Promise<{ allow: boolean }>; settle: (allow: boolean) => void };

// Holds the asks waiting for the person. An ask never times out and never rejects: only an answer or a deny ends it.
// It keeps the ask's summary only, never the tool's raw input, and logs nothing.
export class PermissionBroker {
  private readonly asks = new Map<string, Pending>(); // insertion order is oldest first
  private readonly listeners = new Set<(pending: PermissionAsk[]) => void>();

  ask(a: PermissionAsk): Promise<{ allow: boolean }> {
    const existing = this.asks.get(a.id);
    if (existing) return existing.answer;
    let settle!: (allow: boolean) => void;
    const answer = new Promise<{ allow: boolean }>((resolve) => {
      settle = (allow) => resolve({ allow });
    });
    this.asks.set(a.id, { ask: { id: a.id, taskId: a.taskId, toolName: a.toolName, summary: a.summary }, answer, settle });
    this.changed();
    return answer;
  }

  answer(id: string, allow: boolean): void {
    const p = this.asks.get(id);
    if (!p) return;
    this.asks.delete(id);
    p.settle(allow);
    this.changed();
  }

  denyAllFor(taskId: string): void {
    this.denyWhere((a) => a.taskId === taskId);
  }

  denyAll(): void {
    this.denyWhere(() => true);
  }

  pending(): PermissionAsk[] {
    return [...this.asks.values()].map((p) => ({ ...p.ask }));
  }

  onChange(cb: (pending: PermissionAsk[]) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private denyWhere(match: (a: PermissionAsk) => boolean): void {
    const denied = [...this.asks.values()].filter((p) => match(p.ask));
    if (denied.length === 0) return;
    for (const p of denied) {
      this.asks.delete(p.ask.id);
      p.settle(false);
    }
    this.changed();
  }

  private changed(): void {
    const pending = this.pending();
    for (const cb of [...this.listeners]) cb(pending);
  }
}
