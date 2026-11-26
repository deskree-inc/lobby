# 0004. Microapp tools are declared the WebMCP way, with a Lobby-supplied shim

- **Status:** Proposed (experiment 2)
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
- **Open gap, not decided:** a tool is described both in the manifest and at run time, with no rule for a mismatch. The recommended rule is that the manifest owns the name, description and schema, the page supplies only the function, and unlisted tools are refused. Settle it before the platform stage and record it here.
- **If experiment 2 fails:** loosen how the page is isolated, within the rules of 0007; if those rules cannot hold, bring it to the product owner.

## Revisit when

Experiment 2 passes (move to Accepted); the WebMCP draft stabilises or ships in the engine Lobby uses; or the manifest-versus-page rule is decided.
