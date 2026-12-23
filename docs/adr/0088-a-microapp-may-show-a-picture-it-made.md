# 0088. A microapp may show a picture it made

- **Status:** Accepted
- **Date:** 2026-12-23
- **Decided by:** the writer's call, after the product owner added a public Claude artifact and asked why some of its images didn't load.
- **Amends:** [0087](0087-a-claude-artifact-becomes-a-microapp.md) (pictures the page draws now show)

## Context

A microapp's policy allowed images from its own folder and granted hosts only. A page that draws a picture on a canvas and shows it in an `<img>` gives it a `data:` or `blob:` address, which was refused. In one public artifact all 24 small pictures were missing for this reason, though the page drew them without a problem.

## Decision

- `img-src` for every microapp's site also has `data:` and `blob:` (`policyFor` in `apps/lobby/src/main/host/scheme.ts`). It is the same for all microapps, as no check treats one differently from another (0019). Lobby's own pages keep their policy.
- No other directive changes: no script, style, font, frame, `fetch` or media may use these addresses.
- A page converted from an artifact asks for its own pictures with `crossorigin="anonymous"`, so a canvas that draws one can be read back.

## Why it is safe enough

- A `data:` address holds the picture itself, and a `blob:` address names something the page already has in memory. Loading either contacts nobody, so it is no way out for what the page sees.
- An SVG shown as an image runs no script and loads nothing from outside.

## Alternatives considered

- **Only for artifacts.** It would make one kind of microapp different from the rest (0019), for something with no added risk.
- **Changing the pictures while the page runs** into canvases or files of the folder. A page can't write to its folder, and swapping an `<img>` for a canvas breaks the page's own styles and scripts.

## Consequences

- An ordinary microapp can show a picture it draws or receives as data.
- The review of an artifact no longer warns about pictures it draws.
