# 0035. Shorter permission words, and the shared-session warning as a confirmation

- **Status:** Accepted, amended by [0048](0048-hosts-see-the-address-notice-too.md) (the `shared-sessions` words name everyone who sees the address)
- **Date:** 2026-12-07
- **Decided by:** the product owner, 2026-12-07, in chat, while reviewing the add-microapp dialog: each permission's words must be "very clear and direct and concise", the line above the list becomes the title "Permissions", and the shared-session warning moves to the microapp's own page. The product owner then gave the labels and words for agent sessions, both agent permissions, programs, shared tools and shared sessions in chat; the rest are the writer's calls.
- **Amends:** stage 3 plan, decision 4; stage 4 plan, decisions 6 (the words) and 7 (where its warning shows); 0026 (the import review no longer warns: a dialog asks)

## Context

Decision 4 fixed the words the import review and a microapp's settings show for each permission, and the line above them ("<name> was written by someone else. It asks for:"). Read in the built dialog, several were long or roundabout ("Lobby asks you first, unless you chose to always allow one"), and the shared-session warning (stage 4 decision 7) sat at the top of the review for switches that start off.

## Decision

The words are now:

Each permission has a label that says what it lets the app do, and words under it:

| Permission | Label | Words shown |
|---|---|---|
| sessions | See your agent sessions | See each session's folder, title and status. |
| agent tasks that only read | Read files with your agent | Your agent reads this app's folder and answers. (With a cap: "Up to <cap> an hour.") |
| agent tasks that can act | Edit files with your agent | Your agent edits files and runs commands in this app's folder. |
| direct commands | Run programs | Run any program on this Mac as you. |
| tools for outside sessions | Share tools with your agents | Agent sessions outside Lobby can use this app's tools. |
| shared sessions | Shared sessions | Start or join sessions with other people. They see what it sends, and the relay sees your IP address. |
| camera, microphone | Use the camera / Use the microphone | It can send the video (the audio) to other machines. |
| a folder | Read a folder / Read and edit a folder | You pick which one, for <purpose>. |
| a domain, another microapp's tools | Connect to <host> / Use the tools of "<name>" | (the label alone) |

The labels live in `words.ts` beside the words, so the review and a microapp's page say the same.

The review no longer shows the check's notes for an app's author (build files in the folder, a field Lobby doesn't use); `lobby check` still does. The review's list is titled "Permissions", as on a microapp's page; one that asks for nothing shows "Needs no permissions". Each weight is unchanged.

Stage 4 decision 7's warning now reads "Anyone in a shared session with <name> could get it to change files or run commands." It is no longer a banner. When the person turns on the switch that completes the pair (shared sessions together with editing files with the agent, or running programs), in the import review or on the microapp's page, a small dialog titled "Turn on "<label>"?" shows those words, and the switch goes on only with "Turn on". Cancel or Escape leaves it off. Turning either off asks nothing. The product owner chose this on 2026-12-07 over a standing banner.

## Alternatives considered

- Keeping decision 4's sentences: they say the same things in about half again as many words.
- A standing banner, first at the top of the review, then under the switches and on the microapp's page: it read as an error, and it warned about switches the person had not chosen.
- Removing the warning entirely: a person could switch the pair on and never see it.

## Consequences

The words say what each permission allows. They no longer say what stands in its way (the agent's or Lobby's ask before a change or a program), that a read task uses the person's plan, that an app's author writes its tools' descriptions, or that the session list leaves out prompts: those still hold, but the review no longer says them. `words.ts` holds them, and `words.test.ts`, `settings.test.ts` and `check.test.ts` pin them. Threat-model row 31 says where the warning shows.

## Revisit when

Someone reading the review misunderstands a permission.
