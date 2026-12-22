# 0001. A microapp is a folder with a manifest and an ordinary web page

- **Status:** Accepted, amended by [0087](0087-a-claude-artifact-becomes-a-microapp.md) (a Claude artifact is made into such a folder)
- **Date:** 2026-11-25
- **Decided by:** the product owner (the three ways to add one, and "easy to add" as the priority); writer's call on `host.js`, no build step, and the type definitions in the template
- **Design section:** 5.1, 6.3, 6.4

## Context

Lobby hosts small apps of any kind (a meeting companion, a game, a productivity tool). The product owner's priority is that a microapp is easy to add: by asking an agent to generate one, by pasting a git URL, or by dropping in a folder. An agent has to be able to produce one reliably from a guide.

## Decision

A microapp is a folder:

```
lobby.json    manifest
index.html    the screen: an ordinary web page, any framework
host.js       optional: shared-session logic, run by the session's host
service/      optional: a local program for heavy work
```

- The screen is always a web page shown inside Lobby, so heavy graphics, video and audio work without extra machinery.
- Lobby injects a small library (the microapp SDK) into the page. A microapp bundles and installs nothing.
- **Lobby never runs a build.** A folder holds files ready to open; an author with a build step commits the built output. Running a stranger's build scripts at import would execute their code outside the sandbox.
- A microapp's local program (`service/`) is declared and validated but **not run in v1**. Importing one tells the person that local programs are not supported yet.
- Exact manifest field names are left to the builder.

## Alternatives considered

- **An MCP App as the base, with Lobby-only extras.** Packaging, sandbox and permissions come from a published specification and the app opens in other hosts. But every microapp would need its own server process just to show a page, which works against "easy to add", and the specification has nothing for shared sessions or saved state.
- **One source compiled into each vendor's extension format.** Microapps would run inside each vendor's app, but each format is different and changes often, so every output target is a backend to maintain.

The sandbox and declared-permission ideas are borrowed from MCP Apps.

## Consequences

- Anything that runs in a browser becomes a microapp by adding one file.
- Lobby must build its own host, library and permission model (see 0007).
- Exporting a microapp as an MCP App stays possible later and becomes the real job of a "compiler".
- A microapp that needs heavy local computing cannot have it in v1.

## Revisit when

The first microapp needs a local program (then build running them, with a stronger import warning), or when exporting to MCP Apps is wanted.
