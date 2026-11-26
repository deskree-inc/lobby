# 0014. The manifest owns a tool's definition

- **Status:** Accepted
- **Date:** 2026-11-26
- **Decided by:** the product owner
- **Amends:** 0004 (it settles the gap that record left open)
- **Design section:** 6.3, 6.5

## Context

Record 0004 has a microapp describe each tool twice: in `lobby.json`, which the person approves at import, and in the page, which registers the tool when it runs. Nothing said what happens when the two disagree. A page could then register a tool the person never approved, or change a tool's description or inputs after approval. An agent reads the description to decide when to call a tool, so a changed description is a way to steer the person's agent.

## Decision

- The manifest lists each tool's **name, description and input schema**, and owns all three.
- The page supplies **only the function** that runs the tool.
- A tool the page registers that the manifest does not list is **refused**.
- Where the page's registration carries a description or schema that differs from the manifest, the manifest's is used.
- `check` reports a tool that is listed and never registered, and one that is registered and not listed.

## Alternatives considered

- **The page owns the definition, and the manifest is a hint checked at import.** More flexible for an author, and closer to the WebMCP draft as written. Turned down: what the person approved would no longer be what an agent can call.

## Consequences

- What the person approved at import is exactly what an agent sees, including while the microapp is closed.
- Changing a tool means changing the manifest, which is a new version the person approves again (0007).
- A microapp cannot add tools at run time. An author who wants a variable set of actions offers one tool with an input that selects the action.
- Lobby's supplied registration call differs from the WebMCP draft on this point, and the guide has to say so.

## Revisit when

A microapp needs tools that cannot be known when it is written, or the WebMCP draft adds its own way to declare tools ahead of time.
