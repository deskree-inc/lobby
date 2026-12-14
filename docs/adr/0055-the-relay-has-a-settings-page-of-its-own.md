# 0055. The relay has a settings page of its own

- **Status:** Accepted
- **Date:** 2026-12-13
- **Decided by:** the product owner, 2026-12-13, in chat, from a mockup (`docs/mockups/relay.html`) reviewed row by row: which rows, their words, the two choices, the status dots, one Save with a spinner held for a second, and the expand on the design system's curve. Writer's calls are marked below.
- **Amends:** [0031](0031-what-the-settings-view-holds.md) (the relay's rows were on Shared sessions, which has been out of the sidebar since 2026-12-04)

## Context

Every relay setting the core accepts was built (Tasks 100, 106, 115), but only on the Shared sessions page, which the product owner took out of the sidebar on 2026-12-04. The person had no way to see which relay Lobby uses, use their own, check it, or stay on it. On that page the relay was one address field that showed Deskree's address when nothing was saved, so the default and an address of the person's own looked the same.

## Decision

- **A Relay page in settings, after Microapps,** with the `users` icon. Its lead: "Lets microapps connect you with other people, like in a multiplayer game."
- **Connect through: two choices.** "Lobby's default relay (Free, run by Deskree)" and "Custom relay (One you or your team runs)". Choosing the default saves an empty address, which the core already reads as the main relay and which clears a saved access key. Choosing Custom relay opens its Address and Access key fields, with one Save for both. An empty key field keeps a saved key only when the address is the same: a key belongs to one relay, so saving a new address with the key field empty clears the old key in the same change, and the old relay's key is never sent to the new one (*the product owner, 2026-12-13*, on the writer's recommendation). A saved key is never shown, only "Saved".
- **Status,** with Check: a dashed dot and "Not checked" until the person clicks, then a green "Connected" or a grey "Not connected" with Lobby's reason. The button reads "Check", then "Check again". Lobby still contacts the relay only on that click, or when a session is opened or joined.
- **Privacy: Hide your IP address,** the core's relay-only switch: "Only the relay sees it, not the people you connect with. Connections are slower."
- **Save and Check show a spinner for at least one second,** so a quick answer still shows that something happened.
- **Custom relay's fields open and close on the design system's expand curve** (`.3s cubic-bezier(.1,-.01,0,.99)`, the accordion's and Show more's), with no motion when the system asks for less.
- Left off the page, though the core accepts them: the address-discovery server, the name a guest joins with, Paste invitation and Open now. *Writer's call, accepted:* microapps now show their own session controls (0052), and Hide your IP address covers the privacy need that changing the discovery server did.
- *Writer's call:* the Shared sessions page stays in the code, out of the sidebar, as before; its join step is still where a `lobby:` link lands.

## Alternatives considered

- **Show the Shared sessions page again.** Not chosen: it holds rows the product owner did not want, and its single address field did not say which relay was in use.
- **Keep one address field with a "Default" tag.** Offered; the two choices say it without a tag.
- **Add… and Cancel for the access key,** as Shared sessions had it. Not chosen: one Save for both fields is simpler.

## Consequences

- The address-discovery setting has no control in the interface. Its default, a public server run by Google, stays in effect; turning on Hide your IP address stops it being used.
- Hide your IP address applies from the next connection. A session already connected directly stays so until it ends.
- Threat model promise 7 and rows 38 and 73 name the Relay page's Check.

## Revisit when

Shared sessions come back to the sidebar, or someone needs to change the discovery server without staying on the relay.
