# 0057. Lobby offers no way to make a microapp with an agent, for now

- **Status:** Superseded by [0104](0104-an-app-made-in-community-from-the-persons-words.md) (Lobby starts an agent to make an app, in Community; Settings still has no way of its own), and before that amended by [0098](0098-community-opens-on-what-a-person-wants-to-do.md) (Community offers a request to copy for the person's own agent; Lobby still starts no agent to make one)
- **Date:** 2026-12-14
- **Decided by:** the product owner, 2026-12-14, in chat: "'With your agent' … thats what we need to replace with 'Community apps' and then link that to the Community page we built", and "people will build their own apps with their own agents. no need to manage sessions here for now. later we will allow session management but that's in the future". Keeping the main-process draft service and its two settings channels, and taking Community's list out of Settings' add dialog, are the writer's calls, open to correction.
- **Amends:** [0051](0051-no-session-glance-and-no-task-of-the-persons-own.md) (a draft's task no longer opens the task view, since nothing in Lobby starts one), [0056](0056-community-a-tab-of-its-own.md) (Community's one page is the tab), and the stage 3 plan's decision 17 and Task 67 ("Make one with my agent")

## Context

Settings → Microapps offered four ways to add a microapp: From a folder, From git, With your agent and Community apps. With your agent opened "Make one with my agent": the person described a microapp, and Lobby started a drafting task on Claude Code in a new draft folder, asked each of its writes in the task view, and listed the draft under Drafts for review (decision 17, Task 67). Community apps opened a list in Settings' add dialog (0054), beside the Community tab built since (0056).

The product owner wants Lobby to manage no agent sessions for now. People build their own microapps with their own agent, then add them from a folder or from git.

## Decision

- **Settings → Microapps has three ways to add one:** From a folder, From git and Community apps. Community apps takes With your agent's place and opens the Community tab, as Home's + › Community apps does: settings asks main, which tells the board to open the tab, and settings closes over it.
- **"Make one with my agent" is gone from the interface:** its step in the add dialog, the Drafts group and its Review…, and their code in the settings page.
- **Community's list in Settings' add dialog is gone too.** Install in the Community tab opens Add from git with Lobby's public repository and the app's folder filled in, fetched at once into the same review. The settings-only list channel (`settings:community`) is removed; the board's stays.
- **The main process keeps the draft service.** `start_microapp_draft`, the tool that hands the person's own agent a draft folder and the guide (0021), still uses it. The settings channels `settings:start-draft` and `settings:stage-draft` stay registered for the settings caller alone, though no page calls them now.

## Alternatives considered

- **Keep With your agent beside Community apps.** Not chosen: the product owner wants no agent sessions managed in Lobby for now.
- **Remove the draft service and its settings channels too.** Less code. Not chosen for now: the draft tool for the person's own agent still uses the service, and the channels are reachable only from the settings view. Worth doing if session management does not come back.
- **Keep Community's list in Settings' dialog.** Not chosen: two places showing the same list, and the product owner asked for one Community page.

## Consequences

- No task Lobby starts asks for writes in a draft folder; the task view's asks come from microapps' tasks only.
- A draft folder made by the person's own agent through `start_microapp_draft` is added like any folder, with From a folder. Settings no longer lists it under Drafts.
- Threat-model rows 56 and 77.

## Revisit when

Lobby manages agent sessions again, or the draft service and its channels are still unused when that is decided.
