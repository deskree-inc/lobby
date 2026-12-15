# 0061. Docs: a tab of the board's own, drawn from Lobby's README for apps and the microapp guide

- **Status:** Accepted, amended by [0065](0065-community-and-docs-move-like-an-apps-tab.md) (the tab opens last and is dragged like an app's)
- **Date:** 2026-12-15
- **Decided by:** the product owner, 2026-12-15, in chat, on `docs/mockups/docs-tab.html`: one page for people and for agents, "a documentation read me" and not a landing page, that "needs to open in a new tab within lobby"; what Lobby is, how to install an app, how to build one and why, in a clear part for people on top, with what an agent needs below it; a modern, clean type scale; a link to it in Home's + menu, last, under the menu's one line, with a help icon at its right end, and the same link on Settings' Microapps page; the side list pinned and whole in one view, with no scroll of its own; and the tab keeping its close button in settings' bar, so its name does not move when settings opens. The page's words, joining two Markdown files into its text, Lobby reading Markdown with a small reader of its own, the copy being written by the main process, the tab's name, the link's words (How to build apps), showing it in settings' bar, and code blocks with no copy button are the writer's calls, open to correction.

## Context

Lobby had the microapp guide (`docs/microapps/guide.md`), written for the agent that writes a microapp and handed to it by `start_microapp_draft` (0021). A person had nothing to read inside Lobby: what Lobby is, the three ways to add an app, how to get one built and what an app may do were spread over the repository's README, Settings and the guide.

The board already has one tab of its own, Community (0056, 0057). The core ships no runtime package (0020), and 0056 kept Markdown out of a Community app's `about` because Lobby had nothing to draw it with.

## Decision

- **Docs is a second tab of the board's own**, after Community and before the open apps. **How to build apps** opens it: the last item of Home's + menu, and a button beside the title of Settings' Microapps page. It is kept and lit as the Community tab is: kept in the page's session storage and shown in settings' bar while it is open. Unlike Community's, it has its close button in settings' bar too, and that closes it with settings left open. The two are never in front together.
- **Its text is two files of Lobby's own, joined.** `docs/microapps/README.md` is the part for people and ends in a Reference section; the guide follows from its first section on, each heading one level down, so the guide's sections sit under Reference. `docsMarkdown` in `apps/lobby/src/shared/docs.ts` joins them at a marked line in the README. Both files ship in the app's resources. The guide is not changed, and its copy for skills stays as it was.
- **Lobby reads that Markdown itself.** `apps/lobby/src/shared/markdown.ts` reads headings, paragraphs, flat lists whose items may hold more blocks, fenced code, tables, and `code`, bold and links inside a line, into blocks of plain text. It is Lobby's own code, about 150 lines, not a package (0020). The board sets every piece with `textContent`. A link's address is dropped: nothing on the page leads off it.
- **The page follows `docs/mockups/docs-tab.html`:** a list of the sections that stays beside the page, whole and with no scroll of its own, and marks the one being read, one reading column of 680 px, the README's sections numbered, and a type scale of seven steps built from the design tokens (title 40/44, lead 18/28, section 24/32, part 16/24, body 15/24, small 13/18, code 13/20 in Space Mono).
- **Copy for your agent copies the whole page as Markdown.** The board asks, and the main process reads the two files again and writes the clipboard. The board has no call that writes text of its choosing to the clipboard, so a code block has no copy button.
- **The board's calls choose nothing:** `board:docs` returns the joined text and `board:docs-copy` copies it, with no argument; `board:docs-tab` carries one boolean, whether the tab is open. Settings asks main to bring the tab to the front (`settings:open-docs`) or to close it (`settings:close-docs`), and main tells the board.

## Alternatives considered

- **A landing page.** Mocked first (`docs/mockups/apps-page.html`, since removed). Not chosen: the product owner asked for a documentation page.
- **Open the README in the browser.** No code in Lobby. Not chosen: the product owner asked for a tab inside Lobby, and the repository is still private.
- **Write the page as HTML in the board.** No Markdown reader. Not chosen: the words would be kept twice, once for GitHub and once for Lobby, and the agent's copy would be a third.
- **A Markdown package.** Reads all of Markdown. Not chosen: the core ships no runtime package (0020), and the two files use a small part of the language. A test holds the reader to what those files use.
- **Let the board write the clipboard.** Gives each code block a copy button. Not chosen for now: the board is the unprivileged page (0019), and a call that copies any text it is handed is a wider call than the page needs.

## Consequences

- A change to how people add or build apps is made in `docs/microapps/README.md`, and one to what a microapp may do in the guide; the tab shows both at the next start.
- Markdown the reader does not know is shown as the characters typed. `apps/lobby/src/shared/markdown.test.ts` fails if either file starts using a table or a fence the reader misses.
- The README says the `lobby` command works only from a checkout of the repository: the packaged app does not carry `out/cli`. That is a gap in packaging, not a decision made here.
- Threat-model row 83.

## Revisit when

The files need Markdown the reader does not read, Lobby's docs outgrow one page, or a Community app's `about` is to be drawn as Markdown (0056).
