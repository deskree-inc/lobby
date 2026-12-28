# 0107. Apps carry no demo data

- **Status:** Accepted
- **Date:** 2026-12-28
- **Decided by:** the product owner, 2026-12-28, in chat: no microapp should have any demo data. What counts as demo data, and where the rule is written, are the writer's calls, open to correction.
- **Amends:** [0104](0104-an-app-made-in-community-from-the-persons-words.md) (what an agent is told when it makes an app, and what the second reading looks for)

## Context

Five apps in Community opened on a made-up example, or offered one: a flooded storeroom, a school's four-day week, a talk with a boss, four decisions with invented numbers, seven questions about memory. It gave a person something to touch, but it was not theirs. It stood among their own things, on the board and in what the apps' tools gave agents, until they took it away. Nothing in the guide said whether an app may do this.

## Decision

An app opens empty. The first time, its page says what it does and what to give it, with the button that starts, and its widget says the same in a few words.

- **Demo data is anything made up that an app shows or keeps as if it were the person's:** a sample project, an example entry, a made-up name. One that can be deleted, or isn't saved, is still demo data.
- **It isn't** a hint in an empty field, a button that fills one in, or content that is the app itself, such as a game's levels or ready-made checklists to run.
- **Made-up data for tests and for pictures** stays out of the folder Lobby installs.

The guide says so, and its start list. The agent that makes an app in Community is told, and the agent that reads the app looks for it. What the person asks for comes first: someone who asks for an app with examples in it gets them.

## Alternatives considered

- **Have `lobby check` find it.** Not chosen: made-up text looks like any other text, so the check would be wrong in both directions. The second reading is an agent, which can tell.
- **Let an app offer an example on a button.** Not chosen: the product owner said any. The pictures and words on an app's page in Community already show it in use.

## Consequences

- An app with no agent connected may have nothing to show on its first opening, where an example used to work without one. Its empty page has to say what it needs.
- Whoever added one of the five apps and only looked at its example no longer has it after the update. One they changed stays as theirs. That is in the apps' own repository.
- The website plays two of the five in the page. The copies it holds still have their examples and have no agent behind them, so packing the new versions there needs made-up data of the site's own.

## Revisit when

People add an app and leave it, because an empty page doesn't show them what it does.
