# Stage 3, Task 36: The State Store

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Why this file holds one task.** The plan for stage 3 is a draft that the product owner has not reviewed yet (issue #23). On 2026-12-01 the product owner cleared one task of it to be built ahead of that review: the state store, which rests on none of the draft's open questions. This file is that task, copied from the draft. When the stage 3 plan is approved, it takes this task back and this file becomes a pointer.

**Goal:** Give each microapp a place to keep its own small state, as a service in the main process that nothing calls yet.

**Architecture:** One pure service with no Electron import, tested under Vitest alone. Where the state lives and how large it may grow are parameters, chosen later where the service is wired in, so the product owner's answers on both change one line and none of this task.

**Tech Stack:** As the widget board plan: TypeScript 7.0.2, Vitest 5.1.2, fast-check 4.11.0, pnpm 10, Node 22. No runtime package.

**Spec:** `docs/superpowers/specs/2026-11-25-lobby-design.md` section 6.4. Builds on [the widget board plan](2026-12-01-widget-board.md), whose names it uses and never redefines.

## Global Constraints

Everything in the widget board plan's Global Constraints holds. The ones this task leans on:

- **The app ships no runtime package** (ADR 0020). `apps/lobby/package.json` keeps an empty `dependencies`.
- **No check treats any microapp specially.** No code reads "unless it is the glance".
- **Nothing is wired in.** This task adds no call a page can reach, registers nothing with `handleFor`, and changes nothing in `index.ts`, the preload or the library. A later task of stage 3 does that, after the product owner's review.
- **Nothing private in anything committed.** No person's name, email address, home-directory path, private repository name, prompt text or captured tool input. Before every push run `git grep -nIE "$HOME|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}" -- . ':!pnpm-lock.yaml'` and expect no output.
- **Tests use temp folders only.** No test reads or writes Lobby's real data folder or any harness file.
- **Branch.** `stage-1-2`, where the code this builds on lives. (Changed on 2026-12-02 by the product owner: build work now lands on `main`, which stays private until the product owner makes the repository public. `stage-1-2` was merged into `main` and is no longer used.) The service is not reachable from the app until it is wired in.

## Review Focus

Each line has its test in Step 1.

1. A saved state file that is damaged: it is put aside, never overwritten, and the microapp starts again from nothing.
2. Two damaged files in a row: the first one put aside is still there afterwards.
3. Many writes started at once for one microapp: all land, in order, and the file is never half written.
4. A key or an id built to leave the microapp's own folder: refused before any file or folder is made.
5. A write that would pass the size limit: refused, and the file is as it was.

---

### Task 36: The state store

Each microapp's own state, with no permission needed: it is the microapp's own (design 6.4). No Electron.

**Files:**
- Create: `apps/lobby/src/main/microapps/state.ts`, `state.test.ts`
- Modify: `apps/lobby/src/main/microapps/manifest.ts` and `registry.ts`, only to export the id rule as `MICROAPP_ID` from `manifest.ts` and use that one constant in both

**Interfaces:**
- Consumes: the id rule of `parseManifest` from Task 23.
- Produces:

```ts
// manifest.ts
export const MICROAPP_ID: RegExp;                           // the rule parseManifest already applies to an id, unchanged
// state.ts
export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };
export type StateResult<T> = { ok: true; value: T } | { ok: false; reason: string };
export interface MicroappState {
  get(id: string, key: string): Promise<StateResult<JsonValue | undefined>>;
  set(id: string, key: string, value: JsonValue): Promise<StateResult<null>>;
  remove(id: string, key: string): Promise<StateResult<null>>;
  keys(id: string): Promise<StateResult<string[]>>;
  drop(id: string): Promise<void>;                          // the whole folder, on removal
}
export function stateStore(dataDir: string, opts: { maxBytes: number }): MicroappState;
```

State is `<dataDir>/<id>/state.json`, mode 0600, written through a temp file and a rename. An id must match `MICROAPP_ID`. A key matches `^[A-Za-z0-9_.:-]{1,128}$`. Calls for one microapp run one after another. `maxBytes` is the largest the file may be after a write. A file that is not valid JSON is renamed to `state.unreadable-<milliseconds since epoch>.json`, with a suffix `-2`, `-3` and so on if that name is taken, so an earlier set-aside file is never overwritten; the call that found it returns "This microapp's saved state could not be read and was put aside", and the next call starts from an empty state.

Exporting `MICROAPP_ID` changes no behaviour: every existing test of `manifest.ts` and `registry.ts` passes unchanged.

- [ ] **Step 1: Write the failing tests:** `set then get gives the value back after a new store is made over the same folder`, `one microapp's keys are not another's`, `with maxBytes 5 MB a set that would pass it is refused and the file is unchanged`, `a key with a slash or of 129 characters is refused`, `an id that MICROAPP_ID refuses is refused and no folder is made`, `a file that is not valid JSON is put aside once, the call says so, and the next set works`, `a second damaged file is put aside under a new name and the first set-aside file is unchanged`, `twenty sets started together all land, in order`, `drop removes the folder`, `the file has mode 0600`.
- [ ] **Step 2:** Run `pnpm --filter lobby test state`. Expected: FAIL.
- [ ] **Step 3:** Implement. Run the tests, then `pnpm --filter lobby test` and `pnpm --filter lobby typecheck`. Expected: PASS.
- [ ] **Step 4:** Commit with message `feat: each microapp's own state`.

## What this plan does not cover

Everything else in stage 3: putting state into the library on `window.lobby`, where the data folder is, the size limit's value, and removing a microapp's state when the microapp is removed. Those wait for the product owner's review of the stage 3 draft.
