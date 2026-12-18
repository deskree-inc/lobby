// Update all, on the Microapps page of settings: each app with an update on Community, in turn, as its own Check for
// update then Update would do it. An update that adds no permission is approved with the switches as they are now, as
// the Update button on the app's page does. One that adds a permission, or changes what needs a review, is discarded and
// named, so its own page's review is where it is approved (ADR 0023). One failing stops none of the others.
import type { Staged } from "./microapp-page";

export interface UpdateAllApi {
  checkForUpdate(id: string): Promise<Staged>;
  approveImport(token: string, on: string[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  discardImport(token: string): Promise<void>;
}
export interface UpdateAllDone { updated: string[]; review: string[]; failed: string[]; upToDate: string[] }

export async function updateAll(apps: { id: string; name: string }[], api: UpdateAllApi,
  step: (app: { id: string; name: string }, n: number, of: number) => void = () => undefined): Promise<UpdateAllDone> {
  const done: UpdateAllDone = { updated: [], review: [], failed: [], upToDate: [] };
  const discard = (token: string) => void api.discardImport(token).catch(() => undefined);
  for (const [i, app] of apps.entries()) {
    step(app, i + 1, apps.length);
    let staged: Staged;
    try {
      staged = await api.checkForUpdate(app.id);
    } catch {
      done.failed.push(app.name);
      continue;
    }
    if (staged.refusal !== undefined) {
      discard(staged.token);
      done.failed.push(app.name);
    } else if (staged.upToDate) {
      discard(staged.token);
      done.upToDate.push(app.name);
    } else if (staged.update === undefined || staged.update.needsApproval) {
      discard(staged.token);
      done.review.push(app.name);
    } else {
      // Every key but a folder's, so the importer keeps each switch as it is now (as applyReady does).
      const keys = staged.asks.filter((a) => !a.key.startsWith("folder:")).map((a) => a.key);
      const answer = await api.approveImport(staged.token, keys).catch(() => ({ ok: false as const, reason: "" }));
      if (answer.ok) done.updated.push(app.name);
      else done.failed.push(app.name);
    }
  }
  return done;
}

// What Update all did, in a sentence or a few.
export function updateAllWords(done: UpdateAllDone): string {
  const list = (names: string[]) => names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const one = (names: string[], a: string, b: string) => names.length === 1 ? a : b;
  const parts: string[] = [];
  if (done.updated.length > 0) parts.push(`Updated ${list(done.updated)}.`);
  if (done.review.length > 0) {
    parts.push(`${list(done.review)} ${one(done.review, "asks", "ask")} for more, so review ${one(done.review, "it on its", "them on their")} own page.`);
  }
  if (done.failed.length > 0) parts.push(`${list(done.failed)} couldn't be updated. Open ${one(done.failed, "it", "each")} to see why.`);
  return parts.length > 0 ? parts.join(" ") : "Nothing needed updating.";
}
