# 0028. Lobby's window is built like the IDE's

- **Status:** Accepted
- **Amended by:** 0029 (the bar starts 16 px past the lights, not 10)
- **Date:** 2026-12-02
- **Decided by:** the product owner, 2026-12-02: the window's corners as in the IDE, the title bar's content easing into place in full screen when the traffic lights are hidden, and taking the IDE's compiled add-on into the core to do it (accepted in chat the same day). The fallback without the add-on is the writer's call.
- **Amends:** 0020 (the core ships no runtime package beyond Electron)
- **Design section:** 6.10 of [the widget board design](../superpowers/specs/2026-12-01-widget-board-design.md), which said the app does not take the design shell's native module without a decision record

## Context

The IDE prototype and the design system's window (`design/shell`) give their window the window type Safari uses: one with an empty, invisible toolbar. macOS then draws that type's own corners, the larger radius of macOS 26, and places the traffic lights itself. The page sizes its title bar from where the lights landed (twice their middle, content 10 px past them), and in full screen, where the lights are gone, eases the title bar's content to 12 px from the edge in 0.35 s.

Electron has no option for this window type (electron/electron#47514). Its own hidden title bar gives the plain window's smaller corners. The only way found is about 100 lines of Objective-C that add the toolbar, which `design/shell/native/window-style` already holds.

## Decision

- **Lobby's window takes the IDE's window type** through a copy of that add-on in `apps/lobby/native/window-style`, built with `pnpm --filter lobby build:native`.
- **It is Lobby's own code, not a package.** Nothing is downloaded at run time. `node-gyp` is a build tool, in `devDependencies` only, and `dependencies` stays empty.
- **Lobby works without it.** When the add-on is not built, or off macOS, the window keeps Electron's hidden title bar with the lights at 18, 19, and the board's bar uses 52 px and an 80 px inset.
- **The board learns only its bar's size and whether the window is full screen,** through one board call and one push. Nothing about the add-on reaches a microapp.
- **A click on the window while Lobby is in the background also acts,** as in the IDE (`acceptFirstMouse`). That click can land on a widget's page, as any click on it can. Writer's call.

## Alternatives considered

- **Electron's `titleBarStyle` options only.** No compiled code. Turned down: the corners stay the plain window's, which is what the product owner asked to change.
- **Drawing the corners in the page with a transparent window.** Turned down: the shadow, the resize edge and full screen all break, and a transparent window costs more.

## Consequences

- Building the app on macOS needs Xcode's command line tools, and the add-on is built again for each Electron version.
- The packaged app (plan Task 16) has to ship `window_style.node` outside the app's archive, so `require` can load it.
- Full screen: the add-on takes the toolbar off just before entering it and puts it back after leaving, because macOS rounds the snapshot it shows on the way out with the plain window's corners.

## Revisit when

Electron gains an option for the toolbar window type, or the add-on breaks on a new macOS or Electron.
