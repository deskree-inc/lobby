# 0104. An app is made in Community from the person's words, on the agent they chose

- **Status:** Accepted, amended by [0107](0107-apps-carry-no-demo-data.md) (the agent is told to put no demo data in the app, and the second reading looks for it)
- **Date:** 2026-12-27
- **Decided by:** the product owner, 2026-12-27, in chat. Shown a design in which an agent makes the app from Community's "Have your agent make it" and it is reviewed before it is added: "build it, but it should work with any of the ai harnesses connected not only for claude code; also if possible improve the UI/UX of what you proposed". That the files come back as text, that an app is opened unseen, one round of putting right, one app at a time, the words and the screens are the writer's calls, open to correction.
- **Supersedes:** [0057](0057-no-way-to-make-a-microapp-with-an-agent-for-now.md) (Lobby starts an agent to make an app again). What 0057 took out of Settings stays out: Settings has three ways to add an app, and Community is where one is made.
- **Amends:** [0051](0051-no-session-glance-and-no-task-of-the-persons-own.md) (Lobby starts this one kind of task for the person), [0083](0083-lobby-tasks-run-on-the-agent-chosen-in-settings.md) (these tasks run on the agent chosen there; OpenCode's read-only tasks go on after a refusal) and [0098](0098-community-opens-on-what-a-person-wants-to-do.md) (a request can be made in Lobby, and still be copied)

## Context

When no app does what a person searched for, Community offered a request to copy for their own agent. They had to open an agent, paste, answer its questions, find the folder it made and add that from Settings. Someone who doesn't write code rarely gets through that.

Lobby's tasks run on five agents (0083, 0086), and each asks, sandboxes and starts in its own way. An acting task on Claude Code can be let write in one folder without a question for each file. The others have no such setting that holds: Codex's sandbox also opens the temp folder, OpenCode asks for each edit or for none, and Grok Build and Antigravity follow the person's own settings. A design that rests on what each agent may write would be five designs, each needing its own proof, and would break when one of them changes.

## Decision

- **No agent writes a file.** Every task here is read-only on every agent, in a new folder of Lobby's own that holds the guide and, later, the app. The agent answers with the files as text between fixed marks, and Lobby writes them (`src/main/making/answer.ts`): only a path of plain names inside the app, only html, js, mjs, css, json, svg, md and txt, never a dot file or a name an agent reads as its instructions, with caps on size and number. A new file never replaces a link or a folder.
- **It is looked over before it is shown as ready.** Lobby runs its own check. It opens the app once where nobody sees it, with every permission off, no network at all and its own storage thrown away, and notes what fails and takes its picture. Then a second task, a new session that hasn't seen the first one's thinking, reads every file for what would let the person down. What is found goes back to the writer once, and all of it is looked at again. What is still there is shown, and the person decides.
- **The person can try it, change it and add it.** Try opens the app in a window of its own, under the same limits as the unseen opening. A change is asked in their own words, and is kept only when its whole answer has come. Review and add opens the review every app goes through (0023, 0024): nothing is installed or granted before the person approves it there.
- **It runs on the agent chosen in Settings for Lobby's tasks**, with that agent's model, effort and account, and the page says which before anything is sent. It says too what that agent's own settings leave open. Without the program, the page says so and offers the request to copy.
- **It works in the background.** One app is made at a time, and 20 are kept until they are added or deleted. Community's tab shows a dot when one is ready, and the system shows a notification when Lobby isn't in front, unless the person turned those off. Stop ends it at once and keeps the files that are whole.
- **The person's words are kept in memory only.** They go to the agent, and to no file and no log of Lobby's. After Lobby restarts, an unfinished app can be deleted or asked for again, and a finished one is still there.
- **`settings:start-draft` and `settings:stage-draft` are gone**, and with them the acting drafting task. `start_microapp_draft`, the tool that hands an agent outside Lobby a folder and the guide (0021), stays.

## Why it is safe

What an agent may do is not what holds the files in place: Lobby is the only writer. A read-only task was already on every agent, denies every request to act, and is given none of Lobby's tools. An agent steered by a file it read can answer with a bad app, and that is the case the review, the check and the switched-off permissions were made for: it is a stranger's app until the person adds it. The second reading makes a bad app less likely and proves nothing, so the page never says that an app is safe.

## What was tried

`src/main/making/maker.live.test.ts` runs all of it on the real Claude Code (2.1.358), Codex (0.180.0) and OpenCode (1.19.6) on Linux, on a stand-in model that tries to write a file inside the folder and one outside before each answer. None was written, nothing was asked, and each could read the guide. It found two things: OpenCode ends its turn at its first refusal, so its read-only tasks are now told to go on; and Codex's text is read only as it streams, as before. **Not tried:** Grok Build, which needs a signed-in account, and Antigravity, whose program couldn't be downloaded where this was built. Both run read-only tasks through the same connector as in 0083 and 0086. Nor was it tried with a real model on a person's plan, or on a Mac or Windows.

## Alternatives considered

- **Let the agent write in the folder.** What the design first proposed, for Claude Code. An agent can test as it goes, and a large app costs it fewer words when one line changes. Not chosen: it holds on one agent of five.
- **Ask for each file, as 0057's drafting task did.** Works on every agent. Not chosen: a person who doesn't write code can't judge a file from its path, and a dozen questions teach them to press Allow.
- **Add the app by itself once it passes.** Not chosen: only the person adds an app or grants a permission (rule 11 of the threat model).
- **Keep giving back what is found until nothing is.** Not chosen: each round spends the person's plan, and a reader asked again and again always finds something.
- **Show the app inside the page, in place of a picture and a window.** Not chosen: a frame on the board is the place of installed apps.

## Consequences

- Threat-model rows 56, 77 and 104, rules 8 and 11, and "Plan allowance" under Not defended.
- Making an app spends the person's plan: at least two turns, usually four. Nothing caps it but one at a time, and Stop.
- An app can hold no picture but an SVG, and no library that is a file on its own, since they come as text.
- A change rewrites each file it touches whole, so a large app costs more to change.
- Changing an app that is already added, and sending one to Community, are not built. The person can ask their agent outside Lobby for both.

## Revisit when

An agent's own way to write in one folder holds on all five, people want to change apps they already have, or the marks around files prove hard for some model to keep to.
