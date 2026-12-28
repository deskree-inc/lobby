# What's new, release by release

One file for each version of Lobby, named for it: `0.1.14.md`. Its text is what the release's page on GitHub says under "What's new", above how to install it ([ADR 0103](../adr/0103-every-release-says-what-is-new.md)).

Write it in the pull request that raises the version in `apps/lobby/package.json`. A release without it stops before anything is signed.

- Write for the people who use Lobby, not for those who build it: what they can do now, and what works differently.
- Say what they have to do themselves, such as updating an app, in the line it belongs to.
- One line for each change, the most useful first. Leave out what nobody using Lobby would notice.
- Start with the list itself. The heading is added for you, and a comment (`<!-- … -->`) isn't published.
- Don't say that Lobby is signed or notarised. How to install it, on each system, is added below your text by `publish-release.mjs`.
