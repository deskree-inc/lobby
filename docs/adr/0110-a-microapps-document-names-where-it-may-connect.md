# 0110. A microapp's document names where it may connect, and a domain switched off is out of reach at once

- **Status:** Proposed. Built and tested on Linux. The product owner asked for the pull request on 2026-12-29 and has not decided on the record yet
- **Date:** 2026-12-29
- **Decided by:** a writer's proposal, after the product owner asked for a try of the network permission
- **Amends:** [0097](0097-a-microapp-connects-directly-to-others-under-a-switch.md) (its header does more than peer connections, and the narrow list it turned down is taken), and decision 26 of the stage 3 plan (a socket open when its domain is switched off is ended)

## Context

A microapp reaches only the domains it declared and the person left on. Its page's policy and Lobby's network guard hold every request to that, and in [experiment 14](../experiments/14-network-switched-off.md) about forty ways of making one were refused with the switches off. Two things got past:

- **A name lookup.** A `dns-prefetch` link in a widget or a full page made this computer ask for any name the microapp chose. So did a link to another site as the pointer rested on it or pressed it, once the page asked for that with a `meta` tag. A name can carry a little of what the microapp holds. It needed no permission, nothing showed, and neither the policy nor the guard sees a lookup. The app being tried in 0104 was already kept from it; an added app was not.
- **`WebTransport` to a domain just switched off.** The policy is fixed when the document loads and the guard never sees `WebTransport` (0026), so an open page could go on making new connections until it was loaded again.

## Decision

- **The engine's list names the hosts the page's policy names.** `connectionsFor` in `scheme.ts` gives `Connection-Allowlist` the microapp's own site (`response-origin`) and each domain it holds, over `https` and `wss`, in place of every address. The engine then looks up no other name, in the document or in one made inside it.
- **A full page that tries to leave its site is loaded again.** With such a list the engine puts its error page in place of the document before Lobby can keep it where it was. Lobby loads the page as it first did, once in ten seconds, so a page that leaves as it loads does not load for ever.
- **A widget that tries to leave is left empty**, as one that tried an outside address already was. A `host.js` that does has stopped, and its session ends.
- **A domain switched off loads the microapp's open page and widget again.** That ends its sockets, its streams and its `WebTransport`.

## Alternatives considered

Each was tried in Lobby on Electron 45.5.0.

- **The engine's setting that turns `dns-prefetch` off** (`--blink-settings=dnsPrefetchingEnabled=false`). Links stop. The lookups under the pointer go on.
- **The header `X-DNS-Prefetch-Control: off`.** The lookups under the pointer stop. Links go on. With the setting above as well, the engine no longer heeds the header, so the two together still leave the pointer.
- **Stop the page before it leaves, and keep the wide list.** Electron tells of the navigation after the engine has refused it; stopping it as it starts ended Lobby.
- **Put every microapp's site on the list too,** so one that goes to another's address stays put as before. The pattern that did it (`*://m-*:*/*`) would also match outside names that begin with `m-`.
- **Leave it, and say so.** A lookup is slow and small. But "reaches nothing outside its own folder" would not be true, and a page can now hold a folder's files (0094) and a picture of the screen (0092).

## Consequences

- An ordinary link to a web page, with no `target`, loads the full page again where it did nothing before, and what was typed and not saved is lost. A microapp opens a web page with `window.lobby.openLink`. No app in Community has such a link.
- A person who switches a domain off loses what an open page of that microapp had not saved.
- A `host.js` or a page loaded unseen keeps a socket it already has until it ends: loading it again would end the session.
- `WebTransport` to a granted name that leads to a local address stays as 0026 left it.
- The protection is Chromium's, so `lookups.spec.ts` runs at each Electron upgrade, beside `peer-block.spec.ts`.

## Revisit when

Electron is upgraded, Electron gives a way to stop a navigation before the engine's list is read, or a microapp in Community needs a page to go somewhere else.
