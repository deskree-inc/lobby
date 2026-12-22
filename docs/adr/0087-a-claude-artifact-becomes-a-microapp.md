# 0087. A Claude artifact becomes a microapp, converted when it is added

- **Status:** Accepted
- **Date:** 2026-12-22
- **Decided by:** the product owner chose, 2026-12-22, for Claude artifacts to be turned into microapps, over a shelf of links and over showing the live artifact inside Lobby. How it is done is the writer's call.
- **Amends:** [0001](0001-microapp-is-a-folder-with-a-web-page.md) (a microapp can also start as one .html file)

## Context

A Claude artifact is one HTML page with its script and style inline. It may load libraries and fonts from a few public hosts, and claude.ai gives it extras such as asking Claude. A microapp's page may load only files of its own folder: no inline script, style or handler, no localStorage, no form submission. So an artifact dropped into a folder with a `lobby.json` shows an unstyled page that does nothing.

## Decision

- **Settings › Microapps › Claude artifact**, and "From a Claude artifact…" in Home's + menu, take the artifact's `.html` file, chosen or dropped. `lobby artifact <file.html> <folder>` does the same from a checkout.
- **Lobby converts the file into an ordinary microapp folder** (`src/main/microapps/artifact.ts`) in its staging folder. The folder then goes through the same check, review and install as any other. Nothing of the artifact runs during conversion.
  - Each inline script and style, and each `data:` picture or font, becomes a file.
  - Each library, stylesheet and font from the hosts an artifact may use on claude.ai is downloaded once, when the app is added, and kept in the folder. Nothing is fetched from any other host. An `integrity` value is checked. A missing script or stylesheet refuses the import; a missing font does not.
- **A small script of Lobby's own runs first on the page** (`artifact-runtime.js`) and gives back what the policy takes away: styles through the CSSOM, handlers from a file written at conversion, `localStorage` and `window.storage` kept in the microapp's state, form submission, links that open in the browser, and copying.
  - A handler the page puts together while it runs, such as `onclick="pick(3)"`, is read by a small interpreter. It knows calls, members, assignments, literals, operators, `if` and `return`. Anything else does nothing and is said in the console.
- **Asking Claude becomes a read-only task on the person's own agent,** under `agent-read`, declared only when the page asks for Claude. This covers `claude.use("sample")`, `claude.complete` and a call to the API's address.
- **The review says what will not work** under "What won't work in Lobby": connectors, data kept or shared on claude.ai, saving files, and the camera and microphone.
- **The same title is the same app.** Its id comes from the title, so adding a newer copy is an update that keeps its data and switches. Check for update reads the file again from where it was.

## Alternatives considered

- **Loosening the policy for these pages** with `'unsafe-inline'` and the libraries' hosts. Far less code, but a page that holds permissions would run any script that reaches it as text, and no check treats one microapp differently from another (0019).
- **Having an agent rewrite each artifact.** Slower, different each time, and it costs the person tokens. An agent is still the way to go further, since the result is a plain folder.
- **Fetching from an artifact's link.** Private artifacts need the person's claude.ai login, which Lobby never touches, and artifacts are off by default when `claude` runs without its terminal, as a Lobby task does.
- **An HTML parser or a bundler as a package.** The core ships none (0020). Splitting a page into tags and text is enough here.

## Consequences

- Artifacts written as React source (`.jsx`, or JSX compiled in the page) are refused, with the advice to ask Claude for one HTML page. React loaded as a library works.
- Pictures the page draws and shows through a `blob:` or `data:` address do not show, and web workers do not start: a microapp's policy allows neither.
- Markup a page builds from other people's words without escaping can call the page's own functions through the interpreter, as it could on claude.ai. It gains nothing beyond what the app was granted.
- The libraries stay at the version downloaded until the artifact is added again.
- The list of hosts is a copy of claude.ai's and has to follow it.
- **Run for real** in Lobby on Linux: a page with Tailwind, Chart.js, React, D3 and three.js, taken from npm's copies of the same files. **Not verified:** the downloads from the hosts themselves, which the build machine could not reach, macOS and Windows, and a question answered by a real agent.

## Revisit when

claude.ai lets another app read a person's artifacts with their consent, or changes what an artifact may load.
