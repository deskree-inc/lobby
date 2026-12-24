# 0091. Components: what microapps need downloaded, asked for in Lobby's own words and kept in Settings

- **Status:** Accepted
- **Date:** 2026-12-18
- **Decided by:** the product owner asked for it: Lobby ships nothing a single kind of microapp needs, the person agrees to each download, sees what was downloaded, opens its folder and deletes it, and nothing is hosted by the Lobby project. The names, the page and the sheet were a writer's proposal, accepted by the product owner, 2026-12-23, by asking for it to be fixed and merged after a review of the pull request. Amends ADR 0090.

## Context

ADR 0090 built `lobby-speech`, the program that runs Moonshine Voice for speech to text and the voice, by linking Moonshine's static library into it: 38 MB inside every Lobby, needed only by microapps that listen or speak. Its model (257 MB) and voice (159 MB) were fetched when a microapp asked, on a click in the microapp's page, with nothing in Lobby's own words about size or memory and no place to see or delete them afterwards.

Moonshine also publishes its library as a shared library inside its Python package on PyPI (`moonshine_voice` 0.1.6, `macosx_15_0_arm64`): `libmoonshine.dylib` and the ONNX Runtime it uses, 37.9 MB together, in an 18.7 MB download. Linked against it instead, the same `speech.cpp` and `speak.cpp` make a 74 KB program. Tried on an M2 Pro: a sentence said by macOS's own voice came back word for word, a sentence was spoken, and memory was 829 MB listening and 490 MB speaking, as before.

## Decision

- **Components.** A component is something a microapp needs downloaded to this Mac, which Lobby knows by name. There are two: **Speech to text** (Moonshine's library and its English medium streaming model) and **Agent voice** (the library and Gradium's Phonon voice). The library is shared: it is fetched with the first of them and deleted with the last. A microapp cannot name a download of its own: every address, size and SHA-256 is written in Lobby's source (`src/main/components/components.ts`).
- **Nothing is hosted by Lobby.** The library comes from PyPI (`files.pythonhosted.org`), the model and the voice from Moonshine's own host, as in ADR 0090. Lobby keeps the two shared libraries from the package and nothing else of it, each checked against its own SHA-256 too.
- **Lobby ships a 74 KB program.** `lobby-speech` is linked against the shared library and looks for it beside itself. When the library is downloaded, Lobby copies its own program into the library's folder and runs it from there; a newer Lobby copies its newer program over it. Without the library the program does nothing.
- **The person agrees in Lobby's own sheet.** A microapp's `prepare()` or `prepareVoice()`, still only right after a click, no longer downloads: it opens Lobby's sheet, which names the microapp and the component, the bytes to download, the memory it uses while it runs, who made it, and for Speech to text that no audio leaves this Mac. Several asks from one click show one sheet. Download fetches it; Not now resolves `{ ok: false }` with a reason the microapp can show.
- **Settings › Components.** A page of its own lists what is downloaded or downloading: each component by name and model, its size, how far a download is, and Delete. A last row gives the total on this Mac, with Show in Finder. Only a microapp's ask downloads one. Delete asks once, says what it frees, stops whatever runs on it, and removes its files; the library goes with the last component that needs it. A file deleted by hand in Finder makes its component missing, and the next ask fetches only what is gone. What a download that failed left is listed too, as Not finished, with its size and Delete; the library alone, with no model beside it, is deleted by Lobby.
- **A deleted component is missing again.** `status()` says `"missing"` and open streams close with "Speech to text was deleted." A microapp shows the person what is missing and offers its own button, which opens the sheet again.
- **Where the files are.** `components/` in Lobby's data folder: `moonshine-0.1.6/` (the two libraries and the copied program), and one folder for the model and one for the voice. Nothing of ADR 0090's `speech/` folder is kept: no build that used it shipped.
- **macOS 15 and later.** The package's library is built for macOS 15, where ADR 0090's was built for macOS 26.

## Alternatives considered

- **Keep the 38 MB program in Lobby, and only the model and the voice as downloads.** Simplest, but every Lobby carries Moonshine whether or not any microapp listens.
- **Download a program the Lobby project builds.** Lobby would ship nothing, but the project would have to host a file for every release. Refused by the product owner.
- **Build the program on the person's Mac.** Needs Apple's command line tools, which most people do not have.
- **Load the library into main.** Main would run Moonshine's code, and a fault in it would take Lobby down (ADR 0090 already refused this).

## Consequences

- Lobby's app is 38 MB smaller. A Mac that uses speech to text downloads 18.7 MB from PyPI and 257 MB from Moonshine, and holds 295 MB; the voice adds 159 MB.
- Lobby now runs a library it downloaded, in a program of its own with an empty environment, after checking it against a pinned SHA-256. A packaged, notarized Lobby built with the hardened runtime will need `com.apple.security.cs.disable-library-validation` on `lobby-speech` to load a library signed by someone else. Today's packaged build signs the program ad hoc and needs nothing more.
- Main makes requests to `files.pythonhosted.org` (redirects stay on https) when the person agrees to a component.
- `pnpm --filter lobby build:speech` fetches the same package at build time to link against, pinned the same way, and still takes the headers from Moonshine's GitHub release.
- The threat model's row 97 says where the library comes from and that the person agrees in Lobby's sheet.

## Revisit when

- A second kind of microapp needs a download: it becomes a component here, written in Lobby's source, not something a microapp names.
- Moonshine stops publishing its library on PyPI, or publishes a shared library in its GitHub release.
- Lobby is notarized: the library-validation entitlement is added to `lobby-speech` only.
