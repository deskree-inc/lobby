# 0098. Community opens on what a person wants to do

- **Status:** Accepted, amended by [0104](0104-an-app-made-in-community-from-the-persons-words.md) (a request can be made into an app in Lobby, not only copied) and by [0105](0105-community-fits-the-window.md) (a shelf shows a full row of its group; the page fits the window)
- **Date:** 2026-12-26
- **Decided by:** the product owner, 2026-12-26, in chat, who asked for ways to improve the Community page, was shown three drawn screens with the changes ranked, and said to build the first three: pictures, groups and a search; what is ready on this computer; what each app can reach. The five groups and their names, the catalog's fields, the words, the search's rules and what Lobby looks for are the writer's calls, open to correction.
- **Amends:** [0056](0056-community-a-tab-of-its-own.md) (the list is pictures under groups, with a list one press away, where it was a list and not cards; the banner gives way to three hand-picked apps; Install reads "Review and add"; an app's pictures no longer move on their own), [0057](0057-no-way-to-make-a-microapp-with-an-agent-for-now.md) (the page offers a request to copy for the person's own agent; Lobby still starts no agent to make an app), and [0074](0074-lobby-says-when-it-or-a-microapp-has-an-update.md) (an update that needs a newer Lobby isn't offered), and [0078](0078-update-all-community-apps-and-git-on-windows.md) (nor put in Update all)

## Context

Community had 26 apps in one list, in the order they were added, each with a name and a sentence written for people who know agents. The five apps anyone could use were the last five. Nothing said that an app needed a program the person didn't have, or a newer Lobby, until it was added and didn't work: Lobby ignores a permission it doesn't know, so an app made for a newer one simply does nothing. The page showed permissions in the manifest's order with no sign of which matter most, though the review marks them, and named other apps by their ids. The pictures changed every five seconds unless the pointer was on them.

## Decision

- **The page asks "What would you like to do?"** Under it: a search, five fixed groups (Think it through, Work together, Follow my agents, Understand code, Play), up to three hand-picked apps, then a shelf a group with three apps' pictures each and See all. A switch shows the same as a list. The groups are Lobby's, in `src/shared/community-page.ts`: a catalog names one and can't add one. An app that names none is under More apps.
- **The search finds an app by what it is for.** It is a few lines of Lobby's own, on the page, over each app's name, line, search words, description and text; nothing typed leaves the page. Every word asked for must be there, but for small ones and the one still being typed. When no app has them all, the page says that no app does it yet, shows the two closest, and offers a request the person can edit and copy for their own agent. Main puts it on the clipboard with Lobby's guide after it.
- **The page says what is ready on this computer.** `board:community-here` gives Lobby's version and whether programs are there: the agent chosen for Lobby's tasks, any agent Lobby works with, git, and GitHub's `gh`. Main looks for the program a task would start, and for the other agents only when the chosen one isn't there, where it already does when it needs one, only while the tab is shown, and again when the person comes back to the window; it starts none of them. With another agent there than the chosen one, an app that gives tasks says to choose it in Settings, and an app that only follows sessions is ready. What it can't check it says it can't. An app that needs a newer Lobby has Update Lobby first in place of Review and add, and its update isn't offered to someone who has an older version of it, there or under Update all.
- **An app's page says what it can reach, in the same four places for every app:** this computer, your agents, other people, the internet. In each, the permissions in the review's own words, the riskiest first, and a warning sign on a place that holds one of the highest risk. A place it doesn't ask for says so. The internet's says only that the app names no outside address, never that it sends nothing, and that what it runs can still go online when it runs programs, servers or an agent that acts. Other apps it uses are shown by name, under Works with.
- **`catalog.json` carries what this needs**: per microapp `group`, `line` (at most 80 characters), `search` (words, at most 300 characters), `needs` (names Lobby knows, or `{ "text": … }`) and `lobby` (the oldest version it works with); at the top, `picks`, up to three ids. Each is optional; one of the wrong kind is dropped and the app stays. Older versions of Lobby ignore them all, so the catalog keeps `featured` and `banner` for those.
- **Nothing on the page moves on its own.** An app's pictures are one large and the rest under it, each a button.

## Why it is safe

The list still grants nothing, and the board still installs nothing: Review and add sends the app's id and Settings opens its review, as in 0056. The new words from the repository are capped and set as text. The board learns five things about the computer, none of them a path, a name or a project, and the page has no way to send them anywhere. The board gives main at most a thousand characters for the clipboard, on the person's press; main adds only Lobby's own guide.

## Alternatives considered

- **Keep the list and add a search box to it.** Less change. Not chosen: a search helps only someone who knows what to look for, and the names say little on their own.
- **Ratings, or how many people use each app.** Not chosen: Lobby sends no telemetry, and with 26 apps a count would say little.
- **Look at the person's projects to say which apps fit.** Not chosen: 0040 has the person say yes before anything reads that list.
- **Run `gh auth status` to know that it is signed in.** Not chosen: the page starts no program. It says to sign in once.

## Consequences

- Threat-model row 77.
- Lobby 0.1.13 and older read no `catalog.json` over 64 KiB, and the new fields take it from about 19 KB to 26 KB. At that rate it reaches the limit at about 60 apps.
- An app made for a newer Lobby is stopped at its page only when the catalog says so. From git, it can still be added.
- "Ready" means that what Lobby can look for is there, not that the app will work.

## Revisit when

The catalog nears 64 KiB, a group grows past about a dozen apps, or people outside the Lobby team add apps and the page needs to say who made each.
