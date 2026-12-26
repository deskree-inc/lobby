# 0066. A failed task tells its microapp why, in Lobby's own words

- **Status:** Accepted
- **Date:** 2026-12-15
- **Decided by:** the product owner, 2026-12-15, in chat: a map that failed said only "Your agent stopped before it finished.", and an error should say what went wrong and what to do when the fix is on the person's side. Which failures get a sentence, their words, and keeping the harness's own text out are the writer's call.
- **Amends:** [0060](0060-a-microapp-hears-a-tasks-text-as-it-is-written.md) ("a microapp still hears ... no error")
- **Amended by:** [0102](0102-a-task-says-when-claude-code-does-not-use-its-sign-in.md) (a tenth sentence, for a sign-in that Claude Code has and does not use)

## Context

A microapp's task that failed ended with `{ type: "done", outcome: "failed" }` and nothing more, so a page could only say that it stopped. Lobby did not know much more either. When Claude Code explains a failure, such as being signed out, it writes a reply in place of an answer, then a result line with `is_error: true` and that reply's text, then exits with code 1 and prints nothing on stderr. Lobby kept only `claude exited with code 1`, or the result's subtype, `success`.

Running the installed program (2.1.332) with a temp config folder and home showed four failures. Each reply carries a kind in `error`, and the result line carries the reason as text:

- signed out: `authentication_failed`, "Not logged in · Please run /login"
- a bad API key: `authentication_failed`, "Invalid API key · Fix external API key"
- no network: `server_error`, "API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)"
- an unknown `--model`: `model_not_found`, "There's an issue with the selected model ..."

They are kept, with their ids zeroed, as `apps/lobby/test/fixtures/claude-code/failed-*.ndjson`. The program also sets `rate_limit` and `billing_error` on such a reply; neither was produced here.

## Decision

- **The connector keeps the reason.** A failed task's `error` is the result line's text when there is one, before stderr and before the exit code; with none, stderr comes first, as before. A failure with no result line that is an error is `unknown`, whatever reply came before it. The connector also gives a word for it, `failure`, from the reply's kind:
  - `authentication_failed` is `signed-out`.
  - `rate_limit` is `limit`.
  - `billing_error` is `billing`.
  - `model_not_found` is `model`.
  - `server_error` is `offline` when its text names a refused, timed-out or unresolved connection, a network or a proxy, and `service` otherwise.
  - A missing program is `not-installed`; Lobby's approval endpoint stopping is `stopped`; anything else is `unknown`.
- **A microapp's failed task ends with `reason`:** `{ type: "done", outcome: "failed", reason }`, where `reason` is Lobby's sentence for that word, from `apps/lobby/src/shared/task-failure.ts`. Each says what happened and what the person can do, for example "Claude Code is not signed in. Run claude in a terminal and type /login, then try again." The guide lists all nine.
- **The reply Claude Code writes in place of an answer is not passed on as text.** A reply that carries a kind in `error` is kept only for its kind, and only the task's own, not a subagent's. Before this, its words reached the page as the agent's text.
- *Writer's call:* **Lobby's sentences, never the harness's text.** The text can name a model the person set, a path or a proxy's address, and an `unknown` failure's stderr can hold anything the program printed. A fixed sentence tells the page only which of nine things happened.
- *Writer's call:* **a sentence, not a code.** Pages show it as it is, and a new failure Lobby learns to name reaches every page without a change to it. A page that wants its own words can compare the sentence.

## Alternatives considered

- **Pass the harness's text through.** Not chosen: it is not Lobby's to vouch for and may carry the person's paths, and it is written for the terminal ("Run --model").
- **Show the reason only in Lobby,** in the glance or a notice, and leave the page's message as it was. Not chosen: the person is looking at the page that failed, and that is where the next step belongs.

## Consequences

- A page learns whether the person's Claude Code is signed in, at its limit or out of credit, but only when a task it started fails. That is the person's account state, not their data; the threat model's row 22 records it.
- `rate_limit` and `billing_error` are mapped from the program's kinds without a capture. If the program words or names them differently, they fall to `unknown`, which still tells the person how to see why.
- The Architecture map shows `reason` when a read fails. Other pages keep their own message until they read it.

## Revisit when

- A failure the person can fix keeps showing as `unknown`.
- A harness other than Claude Code runs a microapp's task.
