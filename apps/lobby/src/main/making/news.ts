// What to tell the person when an app stops being made while they are somewhere else (ADR 0104): Lobby's words and the
// app's name. Nothing for work they stopped or deleted themselves.
import type { Making, MakingState } from "../../shared/making";

export interface News { id: string; title: string; body: string }

export function makingNews(): (list: readonly Making[]) => News | undefined {
  let before = new Map<string, MakingState>();
  return (list) => {
    const ended = list.find((m) => before.get(m.id) === "working" && (m.state === "ready" || m.state === "failed"));
    before = new Map(list.map((m) => [m.id, m.state]));
    if (ended === undefined) return undefined;
    if (ended.state === "failed") return { id: ended.id, title: "Your app couldn't be made", body: ended.reason ?? "Open Community to see why." };
    if (ended.reason !== undefined) return { id: ended.id, title: `${ended.name ?? "Your app"} wasn't changed`, body: ended.reason };
    const open = ended.open.length;
    return { id: ended.id, title: `${ended.name ?? "Your app"} is ready to try`,
      body: open === 0 ? "Try it, then decide whether to add it." : `${open === 1 ? "One thing" : `${open} things`} in it still ${open === 1 ? "needs" : "need"} a look.` };
  };
}
