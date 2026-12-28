# Lobby and its apps

What Lobby is, how to add an app, and how to build one. Written for you and for your agent.

## What Lobby is

Lobby is a desktop app for macOS that sits beside your AI coding agent. It shows how many of your agent sessions are waiting on you, and it runs **apps**: small web apps that your agent can both power and use.

Lobby uses the agent already installed and signed in on your Mac, Claude Code first. It has no model access of its own, and it never sees your login.

An app is a folder of web files. It shows a widget on Lobby's board, a full page in a tab, or both. An app with no widget can still go on the board, as a tile with its icon and name that opens it.

## Why build for Lobby

- **No build step, no SDK, no server.** Plain HTML, CSS and JavaScript. Lobby loads the files as they are.
- **The agent is already there.** Your app asks the person's own coding agent to do work. No API key, no model bill.
- **Agents can use your app.** Offer a tool, and the person's agent can call it, inside Lobby or from their terminal.
- **Share a session, run no backend.** Lobby connects people for a game or a shared tool, directly when the network allows.
- **Safe to hand out.** Nothing runs until the person approves it. They see every permission first, each with its own switch.

## Install an app

There are three ways. Each ends at the same review, where you see what the app can do before you add it.

### From Community

Press **+ › Community apps**, choose an app and press **Review and add**. You can look for one by what you want to do, and each says what it needs on your computer and what it can reach.

### From a GitHub address

Open **Settings › Microapps › From git**, paste a public repository's address and press **Fetch**. If the app is in a folder of the repository, give the folder too:

```
Address     https://github.com/deskree-inc/lobby-microapps
Subfolder   rocket/dist
```

A private GitHub repository works once **Use my GitHub login** is on in **Settings › Microapps**.

### From a folder

Open **Settings › Microapps › From a folder** and choose the folder, or drop it in.

### From a Claude artifact

1. **Paste its link.** Open **Settings › Microapps › Claude artifact**, paste the artifact's claude.ai link and click **Get**. A public artifact opens for review right away. For a private one, Claude Code opens in your terminal to save it: answer what it asks, and the app shows in Lobby next. It has to be signed in to claude.ai.
2. **Or use its file.** Choose the artifact's `.html` file, or drop it in.

It keeps what you save in it, and its questions to Claude go to your own agent. Before you add it, Lobby lists what won't work, such as its connectors. If it's a React artifact, ask Claude to make it one HTML page first.

## Build an app

### In Lobby

You say what you want, and the agent you chose for Lobby's tasks writes it. Nothing to install, copy or paste.

1. **Say what it should do.** Open **Community** and press **Make an app**, or search for what you want: when no app does it, your words are there, ready to be made.
2. **Leave it to work.** Your agent writes the app, Lobby checks it and opens it once, and your agent reads it again with fresh eyes. What they find is put right once. You can do something else: Lobby tells you when it's ready.
3. **Try it.** It opens in a window of its own, with its permissions off and nothing kept. Ask for changes in your own words, as often as you like.
4. **Add it.** **Review and add** shows what it asks for. Nothing is added or switched on before you say so.

It uses your own account with that agent, as any of its tasks does. Choose the agent in **Settings › Agents › Tasks started in Lobby**.

### With an agent outside Lobby

Your agent writes it from the reference at the end of this page. Do it this way to change an app you already have, or to keep it in a repository.

1. **Give this page to your agent.** Press **Copy for your agent** at the top of this page, paste it into your agent, and say what you want:

   ```
   Build me a Lobby app that <what you want>.
   Run lobby check --tools on it before you hand it over.
   ```

2. **Your agent checks it.** The check prints `ok`, or each thing to fix:

   ```
   lobby check my-notes --tools
   ```

3. **Add it.** Open **Settings › Microapps › From a folder** and choose the folder your agent made.
4. **Share it.** Push the folder to a public GitHub repository. Anyone can add it by its address.

### The `lobby` command

Open **Settings › General › Terminal** and press **Install** beside Command-line tool. It works on Mac, Windows and Linux, and needs nothing else. If Lobby shows a line to run, run it once and open a new terminal.

## What an app can do

An app starts with none of these. It names the ones it wants in `lobby.json`, and you switch each on or off.

| It can | In `lobby.json` |
|---|---|
| Show a widget on the board, a full page, or both | `widget` `page` |
| Keep its own state between visits | always |
| Ask your agent to read and answer, or to change files | `agent-read` `agent-act` |
| See which agent sessions are waiting on you | `sessions` |
| Offer tools that agents can call | `tools` |
| Run a command or a local server | `commands` `servers` |
| Reach the outside hosts it names | `network` |
| Work in folders you pick | `folders` |
| Use the camera or microphone | `camera` `microphone` |
| Start a session other people join | `sharedSessions` |

## Reference

Everything from here down is for the agent that writes the app. It is what this version of Lobby does. Here an app is called a microapp.

### Start here

1. A microapp is a folder with a `lobby.json` at its top, and a `page`, a `widget`, or both.
2. Start from the template: `lobby create <folder> --id <id> --name "<name>"`.
3. Scripts go in `.js` files and styles in `.css` files. No inline `<script>`, `onclick=`, `style=""` or `<style>`, and nothing from a CDN.
4. Put text on the page with `textContent`, never `innerHTML`.
5. Ask for the fewest permissions the microapp needs.
6. Ship no demo data. It opens empty, and says what it does and what to give it.
7. Run `lobby check <folder> --tools` and fix every error before you hand it over.

<!-- In Lobby's Docs tab the guide follows here. -->

The rest of the reference is [the microapp guide](guide.md).
