# 0030. Settings is made when the pointer reaches the gear

- **Status:** Accepted
- **Date:** 2026-12-03
- **Decided by:** the product owner, 2026-12-03, in chat: settings opened a split second after the click while Home was instant, and of the ways offered they chose to make it on hover. The grace period and the keyboard case are the writer's calls.
- **Amends:** 0020 (the settings view exists only while the person has it open)

## Context

Settings is a view of its own, made on each open, and costs about 88 MB while it exists (0020). Measured on 2026-12-03, a click on the gear took 70 to 85 ms to show it, almost all of it starting the view's process and loading its page. Keeping one always made would remove the wait but cost 88 MB at all times, over the 50 MB the core may add to the bare shell (0018, 0020).

## Decision

- **The view is also made, hidden, while the pointer is on the gear or the gear has the keyboard's focus.** A click then shows it at once. Opening Microapps from Home's add menu makes a fresh one, as before.
- **Made and not opened, it goes 1.5 s after the pointer or the focus leaves the gear,** unless either comes back first. Writer's call.
- **It is shown only once its page has laid itself out,** so Home's place in the bar does not jump, and then fades in over Home in 240 ms. A page that never says so is shown as it is after a second.
- **Nothing else changes about the view.** Its calls are answered only for its own main frame, as before, and the board can still only ask for it to be made or shown, never for anything on it (0019). The core's limits are still measured with settings closed and the pointer away from the gear.

## Alternatives considered

- **Keep it as it was.** About 80 ms after each click. Turned down by the product owner.
- **Keep one made at all times.** Instant, and 88 MB at all times. Turned down: over the core's limit.

## Consequences

- Passing the pointer over the gear starts a process for up to 1.5 s after it leaves.
- Opening settings from the keyboard is instant only if the gear was focused first.

## Revisit when

Making the view gets fast enough on its own, or the core's memory limit changes.
