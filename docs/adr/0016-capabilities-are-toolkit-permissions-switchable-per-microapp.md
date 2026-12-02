# 0016. Every capability is a toolkit permission, switchable per microapp at any time

- **Status:** Accepted, amended by 0024
- **Date:** 2026-11-26
- **Decided by:** the product owner (capabilities such as shell access come through the toolkit and are managed per installed microapp in settings; commands can run both through the agent and directly, each with its own switch; permissions are changeable at any time). Writer's call on the rules marked below.
- **Amends:** 0007 (approval is no longer only at import)
- **Design section:** 6.3, 6.4, 6.6

## Context

Record 0007 has an imported microapp declare what it wants and the person approve the whole list at import. After that there was no place to see what a microapp holds or to take one thing back, short of removing it. The product owner also wants things as strong as shell access to be available to microapps, provided through the toolkit and managed per microapp.

## Decision

- **Every capability comes through the toolkit.** The injected library is the only way a microapp gets one. There is no other route to the person's agent, files, network, commands or devices.
- **Every capability is a permission:** declared in the manifest, approved at import, and listed on that microapp's own page in Lobby's settings.
- **Each permission has its own switch, and the person can change it at any time.** The permissions are: agent tasks that only read; agent tasks that can act; running commands directly; each granted folder; each network domain; shared sessions; offering tools to sessions outside Lobby; using another microapp's tools; the camera; the microphone.
- **Commands can run in two ways, each its own permission:**
  - **Through the person's agent.** The microapp asks for an acting task, the command runs inside the harness, and the harness's own approval prompt still appears in Lobby.
  - **Directly, as a toolkit call.** The microapp runs a command without the agent. No harness prompt stands in the way, so Lobby asks the person itself.
- Writer's calls, to be confirmed when stage 3 is planned:
  - Both command permissions are **off by default**, like everything else in 0007.
  - Importing a microapp that declares direct commands shows the **strongest warning** Lobby has, because a command is not sandboxed: once allowed it can do anything the person's account can.
  - Switching a permission off **takes effect at once**, and stops anything of that kind the microapp is running.
  - A permission the person switched off stays off across updates.
  - Other people's words never start a direct command, which extends 0008.

## Alternatives considered

- **Commands only through the agent.** The harness's prompt is then always the last check, and Lobby builds no approval of its own. Recommended by the writer; the product owner chose both ways, so that a microapp can run a command without spending plan allowance.
- **Approve at import only**, as 0007 said. Less to build. Turned down: the person could not take one permission back.

## Consequences

- Stage 3 grows: a permissions page per microapp, a direct-command call in the library, and Lobby's own approval for it.
- **How a direct command is approved is not designed:** every time, once per exact command, or by a list the person sets for that microapp. The stage 3 plan has to settle it, and it is the riskiest thing a microapp can do.
- Whether `host.js`, which runs on a session host's machine, may use direct commands is also open. Record 0005 says it gets nothing beyond the microapp's approved permissions.
- Electron approves every web permission request unless told otherwise, so each microapp's session must refuse by default and grant the camera or microphone only when that permission is on.
- The guide has to teach authors to ask for the least they need, since every declared permission is shown to the person.

## Revisit when

Stage 3 is planned (settle how a direct command is approved), or a microapp needs a capability that is not on the list.

## Writer's calls confirmed, and amended by 0024 (2026-12-02)

On 2026-12-02 the product owner confirmed the five writer's calls above (decision 14 of the stage 3 plan):

- Both command permissions are off by default.
- Importing a microapp that declares direct commands shows the strongest warning.
- Switching a permission off takes effect at once and stops anything of that kind the microapp is running.
- A permission switched off stays off across updates.
- Other people's words never start a direct command. This is enforced where Lobby can see it: content handed over as `data` never reaches a command, and each command the person has not chosen to always run is asked in a dialog.

Record 0024 settles the open question of how a direct command is approved. Lobby asks before every run, with "Don't run", "Run once" and "Always run this command", the last remembered for that microapp and that exact program, arguments and folder.

Record 0025 settles the agent tasks a microapp starts. They run on Claude Code only, so the harness's own prompt still appears before each command such a task runs, as this record says.

Whether `host.js` may use direct commands is still open.
