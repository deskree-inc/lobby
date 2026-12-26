# 0056. Community: a tab of its own, with a page per app

- **Status:** Accepted, amended by [0057](0057-no-way-to-make-a-microapp-with-an-agent-for-now.md) (Settings' Community apps opens this tab; the list in Settings' dialog is gone), and by [0065](0065-community-and-docs-move-like-an-apps-tab.md) (the tab opens last and is dragged like an app's), and by [0080](0080-community-without-git-and-older-git.md) (fetched as GitHub's archive, not cloned), and by [0098](0098-community-opens-on-what-a-person-wants-to-do.md) (pictures in groups with a search, what is ready on this computer, and what each app can reach)
- **Date:** 2026-12-13
- **Decided by:** the product owner, 2026-12-13, in chat, on `docs/mockups/community-apps.html`: Community opens as a new tab beside Home, not inside Settings; the page is titled Community, with a banner, then "Available apps" as a list, not cards; each app has a simple page of its own; Rocket's banner is a real frame from the game, a wide view of the terrain; and two apps on their way, Architecture map and Obysphere, shown with no link. That Install hands over to Settings' review instead of the tab installing, the `catalog.json` fields, and the image rules are the writer's calls, open to correction.
- **Amends:** [0054](0054-community-apps-from-lobbys-public-microapps-repository.md) (where the list opens and what it shows)

## Context

ADR 0054 put the list of Lobby's public microapps in a step of Settings' add dialog. The product owner then asked for a store-like page in a tab of its own: a banner for one app, the apps as a list, and a page for each with what it does, what it asks for, its version, size and source.

A tab beside Home is drawn by the board page, which installs nothing (0019): only the settings view adds a microapp, and its review is where a permission is first granted (0023).

## Decision

- **Community is a tab of the board's own**, after Home, opened from Home's add menu ("Community apps…"). It is the board page's, not an app open inside: main knows nothing of it. It is kept in the page's `sessionStorage`, so the reload that follows an install brings it back on the same page. An app brought to the front puts it behind; Home, or closing it, shows Home.
- **The board reads the list and installs nothing.** `board:community` gives it the list main reads as in 0054. Install sends `board:community-add` with the app's id; main looks the id up on the list it last read and opens Settings at `community:<folder>`, where the page fetches that folder of the fixed repository into the ordinary review. The board can name only a folder on that list, and nothing is granted before the person presses Add in the review. Open, for an app already installed, brings its page to the front as the app list does.
- **`catalog.json` carries the page's words and pictures**: per microapp `about` (plain text, at most 4,000 characters, a blank line between paragraphs), `banner` (a path in the repository) and `featured` (the first marked is the one in the banner); and at the top `soon`, up to 20 apps on their way, a name and a line each, shown with no link. Fields of the wrong kind are dropped. Name, description, version and permissions still come from each `lobby.json` (0054); the permissions are shown in the review's own words (`words.ts`), and the size is the bytes in the folder.
- **Images are copied out of the clone into memory and checked** before it is removed: an icon is the manifest's `icon`, PNG or SVG, at most 256 KiB; a banner is PNG, JPEG or WebP, at most 1 MiB. Each path is plain and walked one real folder at a time, the file is plain (`lstat`), and its first bytes must be its type's. The board shows them from `lobby-app://board/_community/<id>/icon|banner`, served with the type checked and the board's policy; the list read next replaces them.

## Alternatives considered

- **Let the Community tab install, with the review in the board page.** One flow in one place. Not chosen: it gives the board page the right to install, against 0019, for a gain of one window. Worth reconsidering if handing over to Settings proves confusing.
- **Keep the list in Settings' add dialog only.** Not chosen: the product owner wants a page of its own. The dialog's step stays, reached from Settings → Microapps.
- **Send images to the board as `data:` URLs.** No new route. Not chosen: the board's policy allows images from its own site only, and widening it for every page of the board to accept any `data:` image is a larger change than one route that serves only what main checked.
- **Write `about` as Markdown, or read the microapp's README.** Not chosen: Lobby ships no renderer (0020), and a README is written for developers.

## Consequences

- Opening the Community tab makes one shallow clone, as 0054's step did; Install makes a second, in Settings. A reload of the board page after an install reads the list again.
- Threat-model row 77.
- Two places show the list for now: the Community tab and Settings' add dialog.
- Screenshots are not shown yet.

## Revisit when

People find the hand-over to Settings confusing, screenshots are wanted, or the list is slow enough to keep between reads.
