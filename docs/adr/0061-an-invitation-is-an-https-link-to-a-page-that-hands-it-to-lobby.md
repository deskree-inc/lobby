# 0061. An invitation is an https link to a page that hands it to Lobby

- **Status:** Accepted
- **Date:** 2026-12-15
- **Decided by:** the product owner, 2026-12-15, in chat: the invite should be a link a friend can click in a chat message, served for now from GitHub Pages on the public `lobby-microapps` repository, until Lobby's own repository moves. What the page says was agreed in the same chat. The parts marked as a writer's call were not asked.

## Context

[ADR 0026](0026-how-a-shared-session-is-carried.md) made an invitation one line of text, `lobby:join#…`, that is also a link: a packaged Lobby registers itself with macOS for `lobby:` links. Hosting a Rocket game, the product owner got what looked like a code, not a link. Two things stand in the way of clicking it:

- Chat apps make few schemes besides `https://` clickable. macOS's own link detection, which Messages, Notes and Mail use, finds no link in `lobby:join#…`, and does find one in `lobby://join#…` and in `https://…/join#…` (tried on this Mac with `NSDataDetector`). Microsoft Teams and Confluence do not make custom schemes clickable either.
- A `lobby:` link opens nothing on a Mac without a packaged Lobby, and gives a guest no word on what it is.

## Decision

- **Lobby writes the invitation as `https://deskree-inc.github.io/lobby-microapps/join/#` followed by the same base64url JSON as before.** Rocket and every other microapp are unchanged: a page copies its session's invitation without seeing it ([ADR 0052](0052-a-page-copies-its-sessions-invitation-without-seeing-it.md)). *The product owner.*
- **That page hands the invitation to Lobby.** It is `docs/join/` in `lobby-microapps`, served by GitHub Pages. It reads the part after the `#`, which browsers never send to a server, takes it out of the address bar, shows "Join <microapp name> in Lobby" and an **Open in Lobby** button whose link is `lobby:join#` followed by that same part. Lobby then opens at its join step, as it does for a `lobby:` link today: nothing connects until the person presses Join. *The product owner.*
- **Without Lobby, the page says "Don't have Lobby yet? Ask the person who sent you this link."** Lobby's repository is private, and its name must not appear on a public page. A download link replaces that line once Lobby is public. *The product owner.*
- *Writer's call:* **Lobby reads both forms when pasted, and opens only the `lobby:join#` form as a link.** The https form is a web page; macOS never hands it to Lobby. `links.take` refuses it with Lobby's own words, so the rules of [row 66](../security/threat-model.md) hold unchanged for whatever opens a `lobby:` link.
- *Writer's call:* **only this one page's address is read.** Another host, another path, `http://`, or the page without its `#` is refused like any other text. When the page moves, Lobby writes the new address. An invitation lives only as long as its session, so the old address needs to be read only by a Lobby still running an older version.
- *Writer's call:* **the page sends the invitation nowhere.** It has no outside script, style, font or image, no fetch, no form and no referrer, under a Content-Security-Policy of `default-src 'none'` with only its own files allowed. It reads only the microapp's name, shows it as plain text, and leaves every other check to Lobby.
- *Writer's call:* **the page opens Lobby only on a press.** Opening `lobby:` on load would show Safari's "address is invalid" alert to everyone without Lobby.

## Alternatives considered

- **Keep `lobby:join#…`.** Not clickable in most chat apps, and gives nothing to someone without Lobby.
- **`lobby://join#…`.** Apple's apps make it clickable, but only on a Mac that already has Lobby; Slack, WhatsApp and Teams likely still don't.
- **A domain of Lobby's own.** Better in the long run; none exists yet. Moving the page later is the change to `JOIN_PAGE` described above.
- **Have the relay serve the page.** The relay only connects people (0027); a page there would also tie every invitation's link to one relay.

## Consequences

- **Whoever can change the page can read the invitations clicked afterwards.** That is anyone who can push to `lobby-microapps`' `main` branch, and GitHub, which serves it. The page's script reads each invitation, key included, to hand it on. Pushes to `main` go through pull requests, and the page is three small files. New row 83 of the threat model.
- The part after the `#` reaches neither GitHub's server nor a chat app's link preview, which fetches the address without it. The browser's history may keep the whole link from before the page takes it out of the address bar.
- Guests now see what they are invited to before Lobby opens, and a guest without Lobby is told what to do.
- **Design section:** none. The plan's Task 108 and 0026 still say `lobby:join#` is the link Lobby opens; it is now also what the page hands over.

## Revisit when

- Lobby's repository moves to `deskree-inc` or becomes public: move the page, add the download link.
- Lobby has a domain of its own.
