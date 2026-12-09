# 0039. A microapp's memory and processor use shows on its settings page, not on Home

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decided by:** the product owner, 2026-12-08, in chat, looking at Home's list of microapps: "I think the app size should be within the microapps page in settings, next to version no? Lets not show the size in the list in the home." Keeping processor use beside memory, and reading every 5 seconds while the page shows, are the writer's call.
- **Amends:** 0020 (Lobby shows each running microapp's memory and processor use in the microapps view)

## Context

Since Task 30, Home's list of microapps showed "223.7 MB · 0.0% CPU" beside each running one. The product owner read it as the app's size and found it noise on Home, where the list is for opening apps.

## Decision

- Home's list shows each microapp's icon, name and description only.
- A microapp's own page in Settings shows its memory and processor use after its version, as "1.0.0 · 223.7 MB · 0.4% CPU", while it runs. One that does not run shows its version alone.
- The numbers are read when that page shows and every 5 seconds while it stays in sight, never otherwise. The call is `settings:usage`, answered for the settings view alone; the board has no usage call.
- As before, Lobby does nothing with the numbers: no warning, no cap, no closing a microapp.

**What is given up.** The person no longer sees, at a glance on Home, which microapp is heavy. They find it on each microapp's page in Settings.

## Consequences

- Threat model row 47 names the settings page and its tests.
- The number is memory in use while running, not the size on disk; the words say "MB" and "CPU" as before.

## Revisit when

- Someone asks which microapp is slowing Lobby down and cannot find it.
