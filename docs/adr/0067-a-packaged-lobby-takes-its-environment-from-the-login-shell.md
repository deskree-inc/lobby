# 0067. A packaged Lobby takes a few names from the person's login shell

- **Status:** Accepted, amended by 0100
- **Date:** 2026-12-15
- **Decided by:** the product owner, 2026-12-15, in chat: Obysphere worked in a Lobby started from a terminal and said "env: obysphere: No such file or directory" in the one installed from the disk image, and the preview must work out of the box. Which names are taken, how, and the rest below are the writer's call.

## Context

macOS starts an app opened from the Finder with launchd's environment. Measured on the installed preview: `PATH=/usr/bin:/bin:/usr/sbin:/sbin`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `SSH_AUTH_SOCK` and a few of the system's own, and no `LANG`, proxy or certificate settings. A Lobby started with `pnpm` inherits the terminal's, so every check before the preview had them.

With launchd's:

- A microapp's direct command `/usr/bin/env obysphere` finds nothing: `obysphere` is in `~/.local/bin`, and it is itself a script that runs `node`, which is in `/opt/homebrew/bin`.
- Claude Code installed with npm is a `#!/usr/bin/env node` script, so every task, and the version check, fails.
- A program that reads `LANG` falls back to ASCII; one behind a proxy, or a company certificate, cannot reach the network.
- Settings says `.local/bin` is not on the PATH when it is.

Lobby already asked the login shell for single programs: `claude` (`resolveProgram`) and the servers' PATH. Each did so its own way, with its own time limit, and nothing else Lobby starts got either.

## Decision

- **Once at start, a packaged Lobby asks the person's login shell for a few names and adds them to its own environment** before anything starts a program, so every program Lobby starts gets them: Claude Code, a microapp's commands, servers, git.
- **The names:** `PATH`, `LANG`, `LC_ALL`, `LC_CTYPE`, `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` and `ALL_PROXY` in both cases, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME`. The last two are where the person's harnesses keep their settings and sign-in, so Lobby connects and runs the same ones their terminal does.
- **Never a key or token.** The shell runs `/usr/bin/env` into `grep` inside itself, and only those names' lines reach Lobby. An `ANTHROPIC_API_KEY` set in a shell profile is not taken: Lobby never reads a harness login (AGENTS.md).
- *Writer's call:* **PATH is the shell's folders, then Lobby's, then the usual install folders**, each once and only absolute. Any other name Lobby already has keeps its value. With no `LANG` from either, Lobby uses one made from the system's language and region, in UTF-8, or `en_US.UTF-8`.
- *Writer's call:* **the shell is run as a terminal's first one would be (`-lic`), but with no terminal and nothing to read,** and ended with its process group after 4 s. A startup file that waits for input, starts tmux or is slow costs at most that, and Lobby then goes on with its own PATH and the usual install folders.
- *Writer's call:* **only a packaged Lobby, not in check mode, that holds the single-instance lock, with a `SHELL`.** A run from a terminal already has the names, and a test hands its own environment.
- **A remembered command is not offered Always while a folder the microapp can write, or a relative one, is on PATH.** A program named without its folder, through `env` or a shell, is found on PATH, which may now hold folders the person's account writes. The person's own folders are trusted as their terminal trusts them; a microapp's are not.
- **Also from this check:**
  - Claude Code not found is looked up again, a minute later at the soonest.
  - Settings shows the `lobby` command only when Lobby runs from the repository, as a packaged build has no tool to point it at (decision 18). *Since [0100](0100-the-lobby-command-ships-with-lobby.md) every package holds the tool, and the row shows there too.*
  - From the disk image or Downloads, Lobby offers to move itself to Applications.
  - The version goes to 0.1.1, so a tester's newer copy wins `lobby:` links over an older one.

## Alternatives considered

- **Pass the person's PATH only to the program that failed.** Tried first: it fixed Obysphere and left Claude Code, `LANG`, proxies and the PATH note as they were.
- **Copy the whole shell environment.** Not chosen: it would read the person's keys and tokens into Lobby.
- **A login shell that is not interactive (`-lc`).** Not chosen: many people add to PATH in `.zshrc`, which only an interactive shell reads, and the servers and `claude` lookups already used `-lic`.

## Consequences

- Lobby starts a login shell once, at start, which adds up to 4 s to opening it, usually well under a second.
- A program the person's account put on PATH runs in place of the system's, as in their terminal. Threat model rows 71 and 85.
- A variable set in a shell profile after Lobby started reaches it at its next start.

## Revisit when

- Lobby is signed and opened another way than the Finder (a login item, a `lobby:` link) that gives it a different environment.
- A program Lobby starts needs a name not listed.
