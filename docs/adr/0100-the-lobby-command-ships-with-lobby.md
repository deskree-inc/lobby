# 0100. The lobby command ships with Lobby, on Mac, Linux and Windows

- **Status:** Accepted
- **Date:** 2026-12-26
- **Decided by:** the product owner, 2026-12-26, in chat: asked for the Install button back in the downloaded app, working on macOS, Linux and Windows. How the command runs, where it goes on Windows and what the Debian package does are the writer's calls, open to correction.
- **Amends:** decision 18 of the [stage 3 plan](../superpowers/plans/2026-12-02-stage-3-microapp-platform.md) (the command runs the packaged app's own tool), [0067](0067-a-packaged-lobby-takes-its-environment-from-the-login-shell.md) (Settings shows the command's row in a packaged Lobby too) and [0070](0070-lobby-runs-and-ships-on-windows-and-linux.md) (Windows has the command; the Debian package's `/usr/bin/lobby` is a script and no longer a link)

## Context

Settings offered Install for the `lobby` command, which makes and checks microapps. It wrote a script that ran `out/cli/lobby.mjs` with `node`. The packages never held that file, so the button was hidden in them on 2026-12-15 (0067), and Windows never had one, as the script was a POSIX one (0070). Only a person with a checkout of this repository could use the command, while the guide tells every agent that writes a microapp to run `lobby check`.

Putting the file in the packages is not enough: it would still need Node, which many people do not have.

## Decision

- **Every package holds the tool.** `package` builds `out/cli/lobby.mjs`, under 100 KB, and copies it beside the main process. The template it copies from was there already.
- **Lobby's own executable runs it.** The script starts Lobby's program with `ELECTRON_RUN_AS_NODE=1`, which makes it Node alone: no window, no profile, no running Lobby needed and no Node to install. `lobby check --tools` starts the same program as the app, in check mode. Visual Studio Code's `code` command works this way. A Lobby run from the repository goes on using `node`.
- **The command goes to `.local/bin` in the home folder on all three systems**, on the person's press only. On Windows that is two files: `lobby.cmd` for the Command Prompt and PowerShell, and `lobby` for Git Bash, which Claude Code uses there. Both carry the marker line, and if either name is taken by a file that Lobby did not write, nothing is written.
- **Lobby still changes no PATH.** When the folder is not on it, Settings shows the one line to run: the profile line on macOS and Linux, a PowerShell line on Windows. It judges by the PATH the person's login shell gave, not by Lobby's own, to which Lobby adds that folder.
- **The command follows Lobby.** At start a packaged Lobby rewrites a command that is already installed when it runs a Lobby that is gone, an older version in the same Windows install, or this Lobby through an older script. It leaves one that runs another Lobby that is still there, and never installs one. Until then a command whose Lobby is gone says to open Lobby once. The Windows uninstaller takes the command away with the Lobby it runs.
- **On Linux `lobby` still opens Lobby.** The Debian package's `/usr/bin/lobby` opened the app, so it still does when typed alone, with a `lobby:` link or with a switch. With words after it, it runs the tool, so there the command works before anyone presses Install. The script that Install writes on Linux does the same.

## Alternatives considered

- **Keep needing Node.** One line less in the script. Not chosen: the person the button is for has downloaded an app, not a toolchain.
- **Run the tool inside the ordinary app**, with a switch of its own. Not chosen: it starts Chromium for each check, needs a display on Linux, and would have to be kept apart from a running Lobby.
- **A program of its own**, Node in one file. Not chosen: about 100 MB more in each package, to sign and to keep up to date.
- **Write the Windows PATH on the press.** It would save a step. Not chosen here: Lobby never edits a profile on the other systems (threat-model row 57), and a PATH written wrongly breaks other programs.

## Consequences

- **`ELECTRON_RUN_AS_NODE` has to stay on.** Electron can be built to ignore it, a hardening that stops another program of the person's from running code as Lobby, with Lobby's own macOS permissions. It has always been on in Lobby's packages, so nothing is weaker than before, but it can no longer be switched off without another way to run the tool.
- The hardened runtime allows it: the signed and notarised 0.1.13 app ran this tool as Node on macOS 15, `--tools` included.
- On Linux `--tools` opens the page in Chromium's sandbox, so it needs what Lobby itself needs: a display, and on Ubuntu 24.04 the Debian package and not the tarball.
- On Windows, a zip unpacked outside the person's own folder, in a folder whose name has letters the machine's old code page lacks, is not found by `lobby.cmd`. The installer never does that.
- The tool runs with the person's own rights, as any program they type does. It opens no connection but `lobby artifact`'s, which fetches the libraries an artifact names.
- The packaged tests install the command and use it, with no Node on the PATH: from sh on macOS and Linux, and from the Command Prompt, PowerShell and Git Bash on Windows, where the installer's test also updates and removes Lobby.
- Threat-model row 57.

## Revisit when

Electron's run-as-Node switch is to be turned off, or people miss the PATH step on Windows.
