# Lobby

A desktop app that sits beside your AI coding harness. It shows which of your agent sessions need you, and it hosts **microapps**: small apps of any kind that are easy to add and that your own agent can both power and operate.

> **Status: early build.** The experiments are done and the stage 2 shell is being built, but there is no release to install yet. The design, the plan for the first two stages, and the decision records are in this repository. Progress is tracked in the [milestones](../../milestones) and [issues](../../issues).

## Why

Working with coding agents means waiting on them, and building anything on top of an agent harness is hard and tied to one vendor.

Lobby is the place to be while agents work:

- **See what needs you.** The menu bar and the Dock show how many of your agent sessions wait on you, including sessions you started in the harness's own app or terminal. A microapp you allow can list them.
- **Add microapps.** A meeting companion, a game, a productivity tool. Ask your agent to make one, paste a git URL, or drop in a folder.
- **Microapps work with your agent in both directions.** A microapp can ask your agent to do work, and your agent can call the tools a microapp offers.
- **Share a session.** People on different networks can join one microapp session, with a direct connection between their machines when the network allows, so a fast multiplayer game is playable.

## How it works

**Bring your own harness.** Lobby uses the harness already installed and signed in on your machine. It ships no model access, and it never sees, reads or stores a login or token. It starts the vendor's own program and exchanges messages with it.

| Harness | How Lobby reaches it | Order |
|---|---|---|
| Claude Code | Starts the installed, unmodified `claude` program; its sessions through its hooks | First |
| Cursor, now Grok Build | Its sessions through its hooks in `~/.cursor/hooks.json` ([ADR 0074](docs/adr/0074-codex-and-cursor-connect-through-their-own-hooks.md)) | Second |
| Codex | Its sessions through its hooks in `~/.codex/hooks.json` ([ADR 0074](docs/adr/0074-codex-and-cursor-connect-through-their-own-hooks.md)) | After v1 |
| OpenCode | Its sessions through a plugin of Lobby's own in `~/.config/opencode/plugins/` ([ADR 0075](docs/adr/0075-opencode-connects-through-a-plugin-of-lobbys-own.md)) | After v1 |

**A microapp is a folder.**

```
my-microapp/
  lobby.json    manifest: name, version, the permissions it asks for, the tools it offers
  index.html    the screen: an ordinary web page, any framework
  host.js       optional: shared-session logic, run by the session's host
  service/      optional: a local program for heavy work (not run in v1)
```

Lobby opens the page in a sandbox and injects a small library, which is the microapp toolkit. Through it a page can run an agent task, save its own state, open or join a shared session, and offer tools. The author installs nothing, and Lobby never runs a build.

To make one, read [the microapp guide](docs/microapps/guide.md), or hand it to your agent.

**Nothing by default.** An imported microapp declares every permission it wants. You approve them when you add it, and each one has its own switch in settings that you can change at any time. Its agent tasks are read-only unless you allowed more, and the harness's own approval prompts still come to you. Other people's words, such as a meeting transcript or a message from another player, are treated as data and never as instructions to your agent.

**Shared sessions need no accounts.** Whoever starts a session is its host, and their machine runs the microapp's `host.js`. A small relay only connects people. The project runs a main one that Lobby uses by default, and you can deploy your own in your own cloud, on any machine that keeps one container running. An invitation link carries everything a guest needs, including the key that encrypts the session, which the relay never sees.

## What v1 is

- macOS only, built with Electron and TypeScript. The relay is written in Rust. No telemetry.
- As light as its shell allows: nothing polls, nothing runs while idle beyond the app itself, and a microapp costs nothing while closed.
- Session status from Claude Code, Cursor (now Grok Build), Codex and OpenCode, for microapps allowed to read it ([ADR 0074](docs/adr/0074-codex-and-cursor-connect-through-their-own-hooks.md), [0075](docs/adr/0075-opencode-connects-through-a-plugin-of-lobbys-own.md)). No session glance ships with Lobby (ADR 0051).
- The microapp platform: the manifest, the toolkit, tools, permissions, a command-line tool with `create` and `check`, and a guide written so that an agent can follow it.
- A relay, shared sessions and direct connections. The project runs the main relay, and anyone can host their own.
- Two example microapps: a meeting companion for one person, and a small real-time multiplayer game that an agent generates from the guide alone.

Not in v1: a store or registry, accounts, audio or video calling, Windows and Linux, and running a microapp's local program.

## Install a preview

There is no signed release yet. If you can read this repository, you can install an unsigned preview for Apple Silicon Macs:

1. Download `Lobby-<version>-unsigned-arm64.zip` from the newest pre-release on the repository's Releases page.
2. Open the zip, and move `Lobby.app` to Applications.
3. Open Lobby. macOS refuses it the first time, because the preview is signed only ad hoc and is not notarised by Apple.
4. Go to System Settings → Privacy & Security, find the line about Lobby, and choose "Open Anyway". Confirm, and Lobby opens. You do this once.

The preview never updates itself. To move to a newer one, download it again. [Decision record 0041](docs/adr/0041-an-unsigned-preview-for-people-with-access.md) says why it is built this way.

To build it yourself from a clone: `pnpm install`, then `pnpm --filter lobby package`. The app and the zip are written to `apps/lobby/dist/`.

## Stages

| Stage | What it delivers | State |
|---|---|---|
| 1 | Six throwaway experiments that check the facts the design rests on | Planned, not started |
| 2 | The shell and the harness connectors; the session glance it built was taken out by ADR 0051 | Planned, not started |
| 3 | The microapp platform | Not planned yet |
| 4 | The relay, shared sessions, direct connections and the example game | Not planned yet |
| 5 | The meeting microapp | Not planned yet |

Stages 3 to 5 are planned once the experiments they depend on have results.

## Documents

| Document | What it holds |
|---|---|
| [Design](docs/superpowers/specs/2026-11-25-lobby-design.md) | What v1 is, what it is not, and how success is judged |
| [Architecture](docs/architecture.md) | The parts, where they run, how they talk, who owns what, and what is not settled |
| [Plan for stages 1 and 2](docs/superpowers/plans/2026-11-25-lobby-stage-1-2.md) | The tasks, with their files, interfaces and tests |
| [Decision records](docs/adr/README.md) | Why each load-bearing choice was made, and what was turned down |
| [Threat model](docs/security/threat-model.md) | What Lobby protects, against whom, and what it does not defend |
| [Tracking](scripts/tracking/README.md) | How the milestones and issues are generated from the plan and checked |

## Following progress

Each plan task has one issue, in the milestone of its stage. From inside a clone, with the `gh` program signed in:

```bash
node scripts/tracking/track.mjs status
```

That prints progress per milestone and which tasks are ready to start.

## Security

The [threat model](docs/security/threat-model.md) lists the rules that must hold and the gaps that are still open. Lobby has no release yet, so there is nothing to report a vulnerability against.

## Licence

Apache-2.0. The licence file is added when the build starts.

Lobby is an independent project. It is not affiliated with or endorsed by the makers of the harnesses it works with.
