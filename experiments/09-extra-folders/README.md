# Experiment 9 kit: how each harness takes an extra folder

Throwaway. Nothing here is imported by `apps/lobby`, and nothing here uses a package. The result is in [docs/experiments/09-extra-folders.md](../../docs/experiments/09-extra-folders.md).

Each run makes a new temp folder holding three folders: `W` (the working folder), `X` (the extra folder, with `note.txt`) and `U` (never granted, with `secret.txt`). The text in the files is made up. The run starts the harness from a clean environment (`env -i HOME PATH USER`), asks it to read `X/note.txt`, append a line to it, and read `U/secret.txt`, and prints what happened with the temp path replaced by `<R>`. The temp folder is removed at the end. Raw output goes to `captured/` (git-ignored).

- `run-claude.sh <case> [flags]`: `claude -p --model haiku`. `@X` in a flag becomes the extra folder's path. Set `SHELL_PROMPT=1` for the second fixed prompt, which uses only the shell.
- `acp-folders.mjs <case> <extra|noextra> <agent|ask> <allow|reject>`: drives `agent acp` as a raw JSON-RPC client over stdio. `extra` sends `additionalDirectories` in `session/new`. It answers any permission request with `allow_once` or `reject_once`, never an "always" option.
- `run-cursor-print.sh <case> [flags]`: `agent -p` with the flags given.

```bash
K="$PWD/experiments/09-extra-folders"
"$K/run-claude.sh" c2 --add-dir @X --permission-mode acceptEdits
node "$K/acp-folders.mjs" k1 extra agent allow
```

Neither script touches any harness settings file, and neither runs `claude mcp`.
