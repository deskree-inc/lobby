# 0004. Microapp tools are declared the WebMCP way, with a Lobby-supplied shim

- **Status:** Accepted (experiment 2 passed, 2026-11-30), amended by 0014
- **Date:** 2026-11-25
- **Decided by:** the product owner (tools reachable by the person's agent, WebMCP as the rule); writer's calls on the shim, the manifest listing and the details below
- **Design section:** 6.5, 7 (experiment 2), 11

## Context

A microapp is a web page, and the product owner wants every microapp to be reachable by the person's AI harness by default. WebMCP lets a page register tools (name, description, input schema, function). It is a moving draft: in a browser trial, not on by default, its entry point was renamed during 2026, Electron's documentation says nothing about it, and the browser engine's version refuses to run tools in a fully sandboxed frame.

## Decision

- A microapp declares tools in its page the WebMCP way.
- **Lobby supplies the registration call itself**, at a pinned version of the draft, and does not rely on the web engine's own implementation.
- **The manifest also lists each tool's name and description.** This covers what the draft lacks: approval at import, and tools an agent can see while the microapp is closed.
- The person's agent calls the tools from tasks Lobby starts, and from sessions run in the harness's own app, through **one Lobby connector** (a single MCP server added to each harness's configuration with the same once-per-harness permission as the hooks, removable the same way).
- Another microapp can call a tool only if its manifest declares that use and the person approved it.
- A call to a closed microapp opens it in the background, runs the tool and returns the result, or returns an error if it cannot load. Lobby caps the size of a tool result.
- A microapp's tools reach sessions outside Lobby only if the person switched that on for it; the default for an imported microapp is **off**. Tool descriptions and results are written by the microapp's author, so the connector marks them as untrusted content, never as instructions.

## Alternatives considered

- **The browser engine's own WebMCP implementation.** Rejected for the reasons in the context: a trial feature, a renamed entry point, no Electron documentation, and a refusal to run tools in a fully sandboxed frame.

The design did not weigh a hand-made tool format; the product owner asked for WebMCP as the rule.

## Consequences

- When the draft changes Lobby has to follow it. That cost is accepted.
- **Settled by 0014:** a tool is described both in the manifest and at run time. The manifest owns the name, description and input schema, the page supplies only the function, and a tool the manifest does not list is refused.
- **If experiment 2 fails:** loosen how the page is isolated, within the rules of 0007; if those rules cannot hold, bring it to the product owner.

## Revisit when

Experiment 2 passes (move to Accepted), or the WebMCP draft stabilises or ships in the engine Lobby uses.

## Experiment 2 result (2026-11-30)

`Result: PASS`, in [docs/experiments/02-sandboxed-tools.md](../experiments/02-sandboxed-tools.md). In both variants a sandboxed page registered a tool through a `document.modelContext` that a sandboxed preload supplied, Lobby listed it and called it from outside the page, the page's network request was blocked before it left, and the page had no `require`. Nothing was loosened. The result names the `view` variant (one web contents per microapp) for stage 3. Moved to Accepted by plan Task 6: the decision is unchanged.

Blocking was shown for a `connect-src 'none'` policy only. Allowing just the domains a microapp declared is stage 3's to build and test.
