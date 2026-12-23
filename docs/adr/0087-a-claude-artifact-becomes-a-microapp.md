# 0087. A Claude artifact becomes a microapp, converted when it is added

- **Status:** Accepted
- **Date:** 2026-12-22
- **Decided by:** the product owner chose, 2026-12-22, for Claude artifacts to be turned into microapps, over a shelf of links and over showing the live artifact inside Lobby, and for a pasted link to be taken too. How it is done is the writer's call.
- **Amended by:** [0088](0088-a-microapp-may-show-a-picture-it-made.md) (pictures the page draws now show)
- **Amends:** [0001](0001-microapp-is-a-folder-with-a-web-page.md) (a microapp can also start as one .html file)

## Context

A Claude artifact is one HTML page with its script and style inline. It may load libraries and fonts from a few public hosts, and claude.ai gives it extras such as asking Claude. A microapp's page may load only files of its own folder: no inline script, style or handler, no localStorage, no form submission. So an artifact dropped into a folder with a `lobby.json` shows an unstyled page that does nothing.

## Decision

- **Settings › Microapps › Claude artifact**, and "From a Claude artifact…" in Home's + menu, take the artifact's claude.ai link, pasted, or its `.html` file, chosen or dropped. `lobby artifact <file.html> <folder>` does the same from a checkout.
- **A public artifact's link is all it takes** (`publicArtifact` in `src/main/microapps/artifact.ts`). Lobby downloads the page from the address claude.ai serves that artifact's files at, a host of its own named by the id in the link. It asks as it would for any web page, as "Lobby", with no login or cookie.
  - The page's other files, such as its scripts, stylesheets and pictures, are downloaded from the same place and keep their paths. A script or stylesheet that can't be had refuses the import. A picture that can't be had is said in the review.
  - The script claude.ai puts in the page for itself is left out.
- **A private artifact is saved by the person's own Claude Code** (`src/main/microapps/artifact-save.ts`), once the dialog has said that it is private. Lobby never sees the login.
  - On macOS Lobby opens `claude` in Terminal with the request as its first message, since the person just asked for it. Elsewhere it opens Claude Code's own `claude-cli:` link, where the person presses Enter.
  - Claude Code asks what it asks in any session, such as whether to trust the folder. Lobby answers none of it.
  - It saves the page to a name Lobby made up for that request, in one folder of Lobby's own, so the person trusts that folder once. Lobby waits up to ten minutes, takes that one plain file and removes it. A second name says it couldn't be read, so Lobby stops waiting.
- **Lobby converts the file into an ordinary microapp folder** (`src/main/microapps/artifact.ts`) in its staging folder. The folder then goes through the same check, review and install as any other. Nothing of the artifact runs during conversion.
  - Each inline script and style, and each `data:` picture or font, becomes a file.
  - Each library, stylesheet and font from the hosts an artifact may use on claude.ai is downloaded once, when the app is added, and kept in the folder. Nothing is fetched from any other host. An `integrity` value is checked. A missing script or stylesheet refuses the import; a missing font does not.
- **A small script of Lobby's own runs first on the page** (`artifact-runtime.js`) and gives back what the policy takes away: styles through the CSSOM, handlers from a file written at conversion, `localStorage` and `window.storage` kept in the microapp's state, form submission, links that open in the browser, and copying.
  - A handler the page puts together while it runs, such as `onclick="pick(3)"`, is read by a small interpreter. It knows calls, members, assignments, literals, operators, `if` and `return`. Anything else does nothing and is said in the console.
- **Asking Claude becomes a read-only task on the person's own agent,** under `agent-read`, declared only when the page asks for Claude. This covers `claude.use("sample")`, `claude.complete` and a call to the API's address.
- **The review says what will not work** under "What won't work in Lobby": connectors, data kept or shared on claude.ai, saving files, and the camera and microphone.
- **The same title is the same app.** Its id comes from the title, so adding a newer copy is an update that keeps its data and switches. Check for update reads the file, or the link, again.

## Alternatives considered

- **Loosening the policy for these pages** with `'unsafe-inline'` and the libraries' hosts. Far less code, but a page that holds permissions would run any script that reaches it as text, and no check treats one microapp differently from another (0019).
- **Having an agent rewrite each artifact.** Slower, different each time, and it costs the person tokens. An agent is still the way to go further, since the result is a plain folder.
- **Lobby opening a private artifact itself.** That needs the person's claude.ai login, which Lobby never touches.
- **Running `claude -p` out of sight, and taking the page from its output.** Built first, and refused by the real program: Claude Code turns artifacts off when another program runs it, and the claude.ai connector that reads them wasn't there either. A variable that says the run is Claude's own desktop app turns them on, and Lobby does not pretend to be another app.
- **An HTML parser or a bundler as a package.** The core ships none (0020). Splitting a page into tags and text is enough here.

## Consequences

- Artifacts written as React source (`.jsx`, or JSX compiled in the page) are refused, with the advice to ask Claude for one HTML page. React loaded as a library works.
- Web workers do not start: a microapp's policy does not allow them. Pictures the page draws and shows through a `blob:` or `data:` address did not show either, until 0088.
- Markup a page builds from other people's words without escaping can call the page's own functions through the interpreter, as it could on claude.ai. It gains nothing beyond what the app was granted.
- The libraries stay at the version downloaded until the artifact is added again.
- The address of a public artifact's files is the one Claude Code itself names, and not a documented interface. If it changes, the link is treated as a private one's.
- A private artifact's link needs Claude Code installed and signed in to claude.ai on a plan with artifacts. It uses a little of that plan. Without it the `.html` file still works.
- For a private artifact the person may have to answer in their terminal. In return they see what is asked, and the rules they set for Claude Code hold.
- A private page is as exact as Claude Code saves it, and Lobby has nothing to compare it with. In the first real try, on macOS, the model wrote a 17 KB page out again, byte for byte the same; the request now asks for a tool that saves it without that, where there is one. A long page takes longer and has more room for a slip.
- A download whose connection is dropped is tried again with the older key exchange: on one network, connections that opened with the post-quantum one were reset every time by two of the hosts.
- A file whose path the page puts together while it runs can't be found ahead of time. One picked by number is tried from 0 or 1 up until one isn't there; for any other, the review says some may be missing. A private artifact of several files comes without them, and is refused.
- The list of hosts is a copy of claude.ai's and has to follow it.
- **Run for real** in Lobby on Linux: a page with Tailwind, Chart.js, React, D3 and three.js, taken from npm's copies of the same files. **Not verified:** the downloads from the hosts themselves, which the build machine could not reach, macOS and Windows, and a question answered by a real agent.

## Revisit when

claude.ai lets another app read a person's artifacts with their consent, or changes what an artifact may load.
