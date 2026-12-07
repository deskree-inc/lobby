# 0010. Electron, macOS only, TypeScript, Apache-2.0, no telemetry, bring your own harness

- **Status:** Accepted, amended by 0017 and 0032 (an update check is a second thing that leaves the machine)
- **Date:** 2026-11-25
- **Decided by:** the product owner (Electron; open source first with revenue possibly later; bring your own harness; no new programming language); writer's call on macOS-only testing, TypeScript throughout, Apache-2.0 and no telemetry
- **Design section:** 2, 4

## Context

Lobby is a desktop app that sits beside the harness a person already uses. It is open source first, with a public launch and revenue as a later decision. A microapp host needs a web engine, and the project has no need for a new language.

## Decision

- **Electron** desktop app (stable 45.5.0 on Chromium 156 on 2026-11-25). Microapp pages need a full web engine for graphics, video and audio.
- **macOS only** for building and testing in v1. Windows and Linux come later.
- **TypeScript throughout**, including the relay. No new programming language.
- **Apache-2.0.** The licence file is added when building starts.
- **No telemetry.** Any record of use stays on the person's machine (for example the local count of days Lobby was opened).
- **Bring your own harness.** Lobby uses the harness already installed and logged in on the machine and ships no model access. It never holds, reads or relays a harness login or token.
- The relay runs anywhere one long-running container runs and uses no service tied to a single cloud provider (0005).

## Alternatives considered

The design did not compare other desktop shells, licences or telemetry options. Electron, bring-your-own-harness and "no new programming language" were the product owner's constraints; the rest were writer's calls made without weighing alternatives. If one is challenged, record the comparison in a new ADR that supersedes this one.

## Consequences

- Larger install and memory footprint than a native shell.
- Testing happens on one platform only in v1.
- Success and the stop rule (daily use after two weeks) cannot be measured by Lobby reporting home; it relies on the local record and the product owner's own use.
- Before any public launch, written confirmation from each harness vendor on third-party use of a subscription login is required (design section 11).

## Revisit when

A revenue decision is made, Windows or Linux support is scheduled, or a vendor's terms change what bring-your-own-harness permits.

## Amended by 0017

Since 2026-11-26 the relay is written in Rust. Everything else in Lobby stays TypeScript: the Electron app, the toolkit, the command-line tool and the microapps themselves. The no-telemetry rule stands, and 0017 keeps it true by having Lobby contact a relay only when the person opens or joins a session.
