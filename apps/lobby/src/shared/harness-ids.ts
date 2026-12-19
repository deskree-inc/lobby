import type { HarnessId } from "./types";

// A record, so the compiler checks that it names every HarnessId exactly once. Its order is the order Settings lists
// the agents in.
const KNOWN: Record<HarnessId, true> = { "claude-code": true, codex: true, cursor: true, opencode: true, antigravity: true };

export const HARNESS_IDS: readonly HarnessId[] = Object.keys(KNOWN) as HarnessId[];

export function isHarnessId(id: unknown): id is HarnessId {
  return (HARNESS_IDS as readonly unknown[]).includes(id);
}
