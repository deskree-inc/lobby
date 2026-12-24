# 0095. One mouse and keyboard for several computers

- **Status:** Accepted, with the pull request that adds it
- **Date:** 2026-12-24
- **Decided by:** the product owner, 2026-12-23: a microapp that lets one mouse and keyboard work a Mac, a Windows 11 computer and a Linux one, with Lobby's own engine rather than an installed Deskflow. How it is built is the writer's call.

## Context

Sharing one mouse and keyboard between computers needs three things a microapp's page can never have: every key and mouse move on one computer, before its own system uses it; made-up input on the other; and a connection between the two. Lobby had none of them. Deskflow, Input Leap and Barrier do this as separate programs under the GPL. A microapp could have driven an installed Deskflow; the product owner chose an engine inside Lobby, so there is nothing else to install.

Reading every key is what a keylogger does, so what matters most is who can see them and when.

## Decision

- **A `desk` permission and `window.lobby.desk`.** Strong weight, off when a microapp is first seen, askable in place. The page sees where the computers sit, their names and which are connected, and can arrange them. It never sees a key, a click, a pointer position, the clipboard, a pairing code, a key or an address. Any microapp may ask for it; Lobby treats none differently (ADR 0019).
- **A program of its own.** `apps/lobby/native/desk` is C with no library but the system's, built by `build:desk` into `lobby-desk`, one per system. It reads input with an event tap on macOS, low-level hooks on Windows and XInput2 on X11, and makes it with CGEvent, SendInput, XTest or, on Wayland, the desktop's own RemoteDesktop portal. It opens no socket and no file. Main talks to it over pipes, one word a line. It runs only while sharing is on.
- **It lets go by itself.** The program holds the mouse and keyboard back from its own system only while they are on another computer. When Lobby closes, stops or says nothing for three seconds, it gives them back and lifts every key it holds down. Ctrl, Alt and Escape together bring them home at any moment.
- **Main keeps no input.** An input event goes from the program to the encrypted connection and is forgotten. Nothing is logged or saved. Before the pointer has left, the program reports only that it pushed against a side.
- **Pairing by a code, in Lobby's own dialogs.** The main computer shows ten letters and numbers (50 random bits) for at most five minutes; the person types them on the other one. The code, stretched with scrypt, is the key of one connection, which carries a random 32-byte key for that pair of computers. The code pairs one computer and is refused after ten tries.
- **TLS 1.2 with a key both ends hold** (`ECDHE-PSK-CHACHA20-POLY1305`, from `node:tls`). Neither end needs a certificate, a wrong key opens nothing, and a key stolen later opens nothing recorded earlier. It is the only such suite in Electron's own TLS library. No package is added (ADR 0020 holds).
- **The local network only.** The main computer listens on port 24817 while sharing is on or a code shows. Addresses outside private ranges are refused both ways. The other computers connect out to it, and find it again by a UDP question when its address changed. That question and its answer prove nothing and nothing rests on them.
- **Only the pointer's own computer is moved.** A joined computer takes input only between "enter" and "leave" from the computer it paired with.
- **Keys cross as places on the keyboard** (USB HID usages), so each computer types with its own layout. Between a Mac and another system, ⌘ and Ctrl trade places from the start; the person can change it for each computer.
- **What is copied goes with the pointer:** text or one picture, up to 8 MB, and it can be switched off.
- **The keys are saved in `desk.json`**, readable only by the person's account, as Lobby's other secrets are.

## Alternatives considered

- **Drive an installed Deskflow** through `commands`. Far less to build and maintain, and the writer's recommendation; refused, because it is one more program to install and set up on each computer.
- **Bundle Deskflow or part of it.** Its licence is the GPL. No code of it is used here.
- **An add-on loaded into main.** A hook that waits on main's one thread makes the whole system's mouse stutter, and a fault would take Lobby down with the mouse held.
- **The relay (ADR 0026).** It would work between networks, but it puts every key on a server's path and adds a delay to each mouse move.
- **Certificates checked by fingerprint,** as Deskflow does. The person compares 64 characters or, more often, clicks yes.

## Consequences

- Each computer needs a Lobby with this in it. A Windows build is still unsigned (ADR 0070), and an antivirus program may object to one that hooks the keyboard.
- macOS asks the person to allow Lobby under Accessibility, and about the local network. Windows may ask about its firewall on the main computer.
- **Not covered.** Windows keeps administrator windows, its permission prompts and its sign-in screen to itself. While a Mac's password field has the keyboard, macOS shows keys to no other program. A Wayland desktop cannot be the main computer. Files are not copied. Two computers must reach each other on a private network.
- Building Lobby on Linux needs the development files of X11, XTest, XInput, XRandR and GIO; the .deb depends on libxtst6, libxi6 and libxrandr2.
- Tests: `apps/lobby/src/main/desk/parts.test.ts`, `desk.test.ts` (two desks over the real connection, with a stand-in for the program), `program.test.ts` (the real program on the system it was built on) and `test/e2e/desk.spec.ts` (the real app).

## Revisit when

- Wayland's InputCapture portal is common enough to let a Wayland desktop be the main computer.
- Someone needs files to cross, or computers on different networks.
