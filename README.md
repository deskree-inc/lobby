# Lobby

**A desktop home for your AI coding agents.** Lobby sits beside Claude Code, Codex, Grok Build (Cursor), OpenCode and Antigravity, shows which of your agent sessions are waiting on you, and runs small apps that your agent can both power and use.

See it and try four of its apps in your browser: **[lobby.deskree.com](https://lobby.deskree.com)**

[![Latest release](https://img.shields.io/github/v/release/deskree-inc/lobby?label=release)](https://github.com/deskree-inc/lobby/releases/latest)
[![Licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-blue)](LICENSE)
![macOS · Windows · Linux](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-lightgrey)

- **See what needs you.** The menu bar, the Dock and the tray count the agent sessions waiting on you, including the ones you started in a terminal.
- **Run microapps.** Games, standups, dashboards, tools for your team. Install one from Community in two clicks, or say what you want there and your agent makes it.
- **Your agent, your login.** Lobby uses the Claude Code already signed in on your machine. It has no model access of its own and never sees your login, key or token.
- **Nothing by default.** Every app lists the permissions it wants before you add it, and each one has its own switch.

---

## Install

Lobby needs **[Claude Code](https://code.claude.com/docs/en/setup) installed and signed in** on the same machine. Lobby does the rest.

### macOS (Apple Silicon)

1. Download **`Lobby-<version>-arm64.dmg`** from the [latest release](https://github.com/deskree-inc/lobby/releases/latest).
2. Open it and drag **Lobby** into **Applications**.
3. Open Lobby from Applications.

The release is signed with a Developer ID and notarised by Apple, so it opens without a warning. Run from Applications, Lobby checks this repository's releases and updates itself. You can turn automatic checks off in **Settings › Updates**.

> Intel Macs are not built yet. If you installed an older `-unsigned` preview, it never updates itself: replace it with the signed release by hand.

### Windows 11 (x64)

> Windows and Linux builds are new. A release carries them once the build workflow has added them, a few minutes after the Mac files. If the release you want has none yet, [build from source](#build-from-source).

1. Download **`Lobby-<version>-win32-x64-setup.exe`** from the [latest release](https://github.com/deskree-inc/lobby/releases/latest) and open it.
2. The Windows build is not code-signed yet, so SmartScreen warns the first time. Choose **More info › Run anyway**.
3. It installs Lobby for you alone, with no administrator, adds it to the Start menu and the desktop, and opens it.

Installed this way, Lobby checks this repository's releases and updates itself: when a new version has downloaded, **Restart to update** appears in the bar and in **Settings › Updates**. You can turn automatic checks off there. Remove Lobby from **Settings › Apps** in Windows; your Lobby settings stay. If your agents use Lobby's tools, turn their switches off in **Settings › Agents** first, or they go on listing tools that no longer answer.

If you'd rather not install, the release also has **`Lobby-<version>-win32-x64.zip`**: unzip it wherever you keep apps and open **`Lobby.exe`**. That copy doesn't update itself; it tells you when a new release is out. If you used the zip before, install with the setup file instead: it keeps your settings and apps. On Windows the Local servers app cannot see the servers running on your machine yet.

### Linux (x64 and arm64)

On Debian, Ubuntu and their relatives, install the `.deb`:

```bash
sudo apt install ./lobby_<version>_amd64.deb   # or _arm64.deb
lobby
```

It installs into `/opt/Lobby`, adds Lobby to your app menu, and puts `lobby` on your `PATH`: alone it opens Lobby, and with `create` or `check` after it, it makes and checks microapps.

On other distributions, use the tarball:

```bash
tar -xzf Lobby-<version>-linux-x64.tar.gz      # or -linux-arm64
./Lobby-linux-x64/lobby
```

Linux builds do not update themselves: download the next release when it is out.

### Build from source

You need [Node.js 22](https://nodejs.org/) and [pnpm 10](https://pnpm.io/installation).

```bash
git clone https://github.com/deskree-inc/lobby.git
cd lobby
pnpm install
pnpm --filter lobby dev        # run it straight from the source
pnpm --filter lobby package    # or build an app for this machine into apps/lobby/dist/
```

`package` builds for the machine it runs on: a `.app`, zip and disk image on an Apple Silicon Mac, a zip and an installer on Windows, and a tarball and `.deb` on Linux. A build made this way is not signed, and only the Windows installer's copy updates itself, to the official releases.

---

## First steps

1. **Connect your agents.** Open **Settings › Agents** and press **Connect** beside Claude Code, Codex, Grok Build (Cursor), OpenCode or Antigravity. Lobby shows exactly what it will add: a few hooks in the agent's own settings file that tell Lobby when a session changes, or for OpenCode a small plugin file of Lobby's own. It keeps a copy of any file it changes and leaves your other settings alone. **Disconnect** takes it out again. Codex runs a new hook only once you trust it: type `/hooks` in Codex after connecting.
2. **Add an app.** Press **+ › Community apps**, pick one and press **Review and add**. You see every permission it asks for before anything runs.
3. **Make your own.** In Community, press **Make an app** and say what it should do. Your agent writes it, Lobby checks it, and you try it before you add it. See [Build a microapp](#build-a-microapp).

You can also add an app from a GitHub address or from a folder on your disk, in **Settings › Microapps**.

---

## What microapps can do

A microapp is a small web app: a widget on Lobby's board, a full page in its own tab, or both. It starts with no permissions, and asks only for the ones it names:

| It can | Field or permission in `lobby.json` |
|---|---|
| Ask your agent to read and answer, or to change files | `agent-read`, `agent-act` |
| See which agent sessions are waiting on you | `sessions` |
| Offer tools that your agent can call | `tools` |
| Run a command or a local server | `commands`, `servers` |
| Reach the outside hosts it names | `network` |
| Work in folders you pick | `folders` |
| Use the camera or microphone | `camera`, `microphone` |
| Connect directly to other people, for a call | `peer-connections` |
| Start a session that other people join | `sharedSessions` |

Its agent tasks are read-only unless you allowed more, and Claude Code's own approval prompts still come to you. Other people's words, such as a message from another player, reach your agent as data and never as instructions.

**Shared sessions need no accounts.** Whoever starts a session hosts it. A small relay only introduces people, and they connect directly when the network allows. The invitation link carries the key that encrypts the session, which the relay never sees. Lobby uses the project's relay by default, and you can [run your own](docs/relay/deploy.md) with one command on a small server.

---

## Build a microapp

A microapp is a folder. No build step, no SDK, no server:

```
my-app/
  lobby.json    name, version, permissions, the tools it offers
  page.html     its full page: an ordinary web page, any framework
  widget.html   its widget on the board (a page, a widget, or both)
```

The fastest way is in Lobby: open **Community**, press **Make an app** and say what you want. The agent you chose in **Settings › Agents** writes it, Lobby checks it and opens it once, and you try it, ask for changes and add it.

To change an app you already have, or to keep one in a repository, let your agent write it outside Lobby:

1. Open Lobby's **Docs** tab and press **Copy for your agent**, or point your agent at [docs/microapps/README.md](docs/microapps/README.md).
2. Tell it what you want. From a clone of this repository, it can check the app with `pnpm --filter lobby cli check <folder> --tools` before it hands it over.
3. Add the folder in **Settings › Microapps › From a folder**.
4. Push it to a public GitHub repository, and anyone can add it by its address. To list it in Community, open a pull request on [lobby-microapps](https://github.com/deskree-inc/lobby-microapps).

The full reference is [the microapp guide](docs/microapps/guide.md).

---

## Privacy and security

- **No telemetry.** Lobby goes online only to check for updates (on by default, one switch turns it off), to fetch Community's catalog, to reach the hosts an app declares and you allow, and to reach the relay when you share a session.
- **No credentials.** Lobby starts the installed `claude` program and exchanges messages with it. It never reads, stores or forwards a harness login or token, and a Lobby hook never answers for you.
- **Sandboxed apps.** Each microapp runs in its own sandboxed frame. The main process checks which frame sent every call, and only the settings view can connect an agent or change a setting.

The [threat model](docs/security/threat-model.md) lists what Lobby protects, against whom, and the gaps that are still open. To report a vulnerability, use [GitHub's private reporting](https://github.com/deskree-inc/lobby/security/advisories/new) rather than a public issue.

---

## Platform support

| | macOS (Apple Silicon) | Windows 11 | Linux |
|---|---|---|---|
| Download | Signed and notarised `.dmg` | Unsigned installer, or a `.zip` | `.deb` and `.tar.gz` |
| Updates itself | Yes | Yes, with the installer | Not yet |
| Session status from Claude Code, Codex, Grok Build (Cursor), OpenCode and Antigravity | Yes | Yes | Yes |
| Those agents using Lobby's tools and your shared apps' tools | Yes | Yes | Yes |
| Community apps that read your projects with Git or GitHub's gh | Yes | Yes | Yes |
| Local servers app | Yes | Not yet | Yes |
| Spend meter app | Yes | Not yet | Yes |

Lobby reads session status from Claude Code, Codex and Grok Build (Cursor) through their own hooks ([ADR 0075](docs/adr/0075-codex-and-cursor-connect-through-their-own-hooks.md)), from Antigravity through its hooks too ([ADR 0085](docs/adr/0085-antigravity-connects-through-its-own-hooks.md); so far run only with its `agy` program on Linux, and on Windows and Linux Lobby finds only `agy`, not the desktop app), and from OpenCode through a plugin of its own ([ADR 0076](docs/adr/0076-opencode-connects-through-a-plugin-of-lobbys-own.md)). The tasks that microapps start, and the apps you make in Community, run on the agent you choose in **Settings › Agents** ([ADR 0086](docs/adr/0086-lobby-tasks-run-on-every-connected-agent.md)). Your own agent sessions use Lobby's tools, and those of the apps you share, once you turn their switch on there; what an agent starts for that is a script on macOS and Linux and a small program on Windows ([ADR 0106](docs/adr/0106-agents-on-windows-reach-lobbys-tools-through-a-program.md)).

---

## Contributing

```bash
pnpm --filter lobby dev          # run the app
pnpm --filter lobby test         # unit tests
pnpm --filter lobby e2e          # end-to-end tests of the built app (macOS)
pnpm --filter lobby typecheck
pnpm --filter lobby cli create <folder> --id <id> --name "<name>"   # a new microapp from the template
pnpm --filter lobby cli check <folder> --tools                      # check a microapp
gh workflow run macos.yml --ref <branch>                            # all the tests on a Mac of GitHub's, for a pushed branch
gh workflow run windows-linux.yml --ref <branch>                    # the unit tests and the builds on Windows and Linux
gh workflow run release.yml                                         # try a signed release of main; publishes only with -f publish=true (ADR 0101)
```

Before you change anything, read [AGENTS.md](AGENTS.md): it holds the rules every change keeps, for people and coding agents alike. The [architecture](docs/architecture.md) explains the parts and who owns which state, and the [decision records](docs/adr/README.md) say why each load-bearing choice was made. Progress is tracked in the [issues](https://github.com/deskree-inc/lobby/issues) and [milestones](https://github.com/deskree-inc/lobby/milestones).

| Folder | What is in it |
|---|---|
| `apps/lobby` | The Electron app: main process, settings view, board and the `lobby` command |
| `microapps` | Microapps that ship with Lobby |
| `templates/microapp` | The template `lobby create` starts from |
| `relay` | The relay for shared sessions, in Rust |
| `docs` | The design, architecture, decision records, threat model and microapp guide |
| `experiments` | Throwaway experiments that checked the facts the design rests on |

## Licence

[Apache-2.0](LICENSE).

Lobby is an independent project. It is not affiliated with or endorsed by the makers of the agents it works with.
