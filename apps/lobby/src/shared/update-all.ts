// Update all, on the Microapps page of settings: each app with an update on Community, in turn, as its own Check for
// update then Update would do it. It runs in the main process (microapps/settings.ts), so leaving the page or closing
// settings does not stop it; the page shows where it is from updateAllState. An update that adds no permission is approved with the switches as they are now, as
// the Update button on the app's page does. One that adds a permission, or changes what needs a review, is discarded and
// named, so its own page's review is where it is approved (ADR 0023). One failing stops none of the others.
// Only what Update all reads of a staged copy (the importer's Staged).
export interface StagedUpdate { token: string; asks: { key: string }[]; refusal?: string; upToDate?: true; update?: { needsApproval: boolean } }
export interface UpdateAllApi {
  checkForUpdate(id: string): Promise<StagedUpdate>;
  approveImport(token: string, on: string[]): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  discardImport(token: string): Promise<void>;
}
// Names, for the words; reviewIds are the ids of the apps whose update asks for more, so the page can offer each one's review.
export interface UpdateAllDone { updated: string[]; review: string[]; failed: string[]; upToDate: string[]; reviewIds: string[] }
// What the page shows: which app it is on while it runs, and what the last run did. Nothing run yet: no done.
export interface UpdateAllState { on?: { name: string; n: number; of: number }; done?: UpdateAllDone }

export async function updateAll(apps: { id: string; name: string }[], api: UpdateAllApi,
  step: (app: { id: string; name: string }, n: number, of: number) => void = () => undefined): Promise<UpdateAllDone> {
  const done: UpdateAllDone = { updated: [], review: [], failed: [], upToDate: [], reviewIds: [] };
  const discard = (token: string) => void api.discardImport(token).catch(() => undefined);
  for (const [i, app] of apps.entries()) {
    step(app, i + 1, apps.length);
    let staged: StagedUpdate;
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
      done.reviewIds.push(app.id);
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
    parts.push(`${list(done.review)} ${one(done.review, "asks", "ask")} for new permissions, so ${one(done.review, "it needs", "each needs")} your review below.`);
  }
  if (done.failed.length > 0) parts.push(`${list(done.failed)} couldn't be updated. Open ${one(done.failed, "it", "each")} to see why.`);
  return parts.length > 0 ? parts.join(" ") : "Nothing needed updating.";
}
