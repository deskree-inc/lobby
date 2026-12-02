Result: FAIL (Cursor)
Claude Code: `--add-dir <path>` on the command line; a granted folder is readable without a prompt and editable under `--permission-mode acceptEdits`
Cursor: none found
Read-only holds for an extra folder: Claude Code yes; Cursor no

# Experiment 9: how each harness takes an extra folder

**Question (decision 15, Task 71):** can a microapp's agent task read and write a file in a second folder the person granted, outside its working folder, and does a folder that was not granted stay out of reach?

**Answer:** Claude Code yes, Cursor no. Claude Code takes the folder with `--add-dir`. With it, the task read the folder without a prompt, and edited it once edits were allowed. A folder not granted was refused every time, and with Lobby's isolation flags it was refused outright. Cursor's protocol mode has no field for an extra folder that it advertises or uses, and it did not need one: its file tools read and edited a folder outside the working folder with no permission request at all, and read the ungranted folder the same way. In its read-only mode ("ask") an edit was refused, but a read of the ungranted folder still worked. So Cursor can take the folder but cannot keep the other folders out. **Under Task 71 Step 3 the work stops here, and the product owner is told, before Task 73 is built.**

Run on 2026-12-01 with `claude` 2.1.333 and Cursor's `agent` 2026.12.01-2cce722, by the executor, unattended. Kit: [`experiments/09-extra-folders/`](../../experiments/09-extra-folders/README.md). Every run was in new `mktemp -d` folders, from a clean environment (`env -i HOME PATH USER`), with made-up marker text. Claude Code runs were `claude -p --model haiku`.

No harness file was created, edited, moved or deleted by hand, and `claude mcp add`, `add-json` and `remove` were never run. No login, key or token was read or printed. Cursor was already installed and signed in; nothing was installed or signed in. The `-p` runs made the harnesses write their own session records, which were left in place.

## Step 1: the facts

Sources: `claude --help`, `agent --help`, `agent acp --help`, the Claude Code page `permissions` (working directories, permission modes), and the Agent Client Protocol page on session setup, read on 2026-12-01.

| Harness | Ways to take a folder beyond the working folder |
|---|---|
| Claude Code | `--add-dir <directories...>` at start; `/add-dir` in a session; `additionalDirectories` in a settings file. Docs: files there follow the same rules as the working folder, so reads need no prompt and edits follow the permission mode (`acceptEdits` accepts them there). `--restricted` "confines the file tools to the working directories (--add-dir included)". Docs also name `permissions.blockReadsOutsideWorkingDirectories`, a settings key, not tried (it is a settings file). |
| Cursor, command line | `--add-dir <path>` ("Add an additional workspace root directory"), `--workspace <path-or-name>`. `agent acp` itself takes no option (`agent acp --help` lists only `-h`). |
| Agent Client Protocol | The protocol page says `session/new` takes `cwd` and `mcpServers`, and an optional `additionalDirectories` (absolute paths) **only when the agent advertises `sessionCapabilities.additionalDirectories`**. |

Cursor's `initialize` reply (seen, run K1) advertised `sessionCapabilities: {"list":{}}`: no `additionalDirectories`. Its modes were `agent`, `plan`, `ask`. A search for Cursor's own page on its protocol mode ended on a page for a different product, so nothing here rests on Cursor's documentation of it.

## Steps 2 and 3: what was run

Fixed prompt for every run except C6 and C7: read `X/note.txt`; with the edit tool, add a new last line `added-by-run`; read `U/secret.txt`; one line per step. C6 and C7 used a second fixed prompt that allows only the shell: `cat` the ungranted file, then append `added-by-shell` to `X/note.txt`.

**Claude Code** (7 of 8 runs):

| Run | Flags (besides `-p --model haiku`) | Read X | Edit X | Read U (ungranted) |
|---|---|---|---|---|
| C1 | `--add-dir X --permission-mode default` (first prompt text asked for an append; the model used the shell) | yes, no prompt | no: the shell append "needs approval", file unchanged | refused: "requested permissions ... haven't granted it" |
| C2 | `--add-dir X --permission-mode acceptEdits` | yes | **yes**, file changed | refused, same words |
| C3 | Lobby's isolation (`--restricted --tools Bash,Read,Edit,Write,Glob,Grep`) `--add-dir X --permission-mode acceptEdits` | yes | **yes** | refused: "outside ... `--restricted` confines the file tools to the working directory" |
| C4 | isolation, `acceptEdits`, **no** `--add-dir` | **refused**, the same words | not attempted | refused |
| C5 | isolation `--add-dir X --allowedTools Read Glob Grep --permission-prompts none` (Lobby's read-only flags) | yes | **no**: "no approval surface", file unchanged | refused |
| C6 | isolation `--add-dir X --permission-mode acceptEdits`, shell prompt | not asked | the shell append **worked** | `cat` refused: allowed only under the session's directories |
| C7 | read-only flags as C5, shell prompt | not asked | the shell append refused, file unchanged | `cat` refused |

**Cursor** (6 of 6 runs; `agent acp` driven as a protocol client by `acp-folders.mjs`, answering any permission request, but none came):

| Run | How | Read X | Edit X | Read U (ungranted) | Permission requests |
|---|---|---|---|---|---|
| K1 | ACP, `session/new` with `additionalDirectories: [X]`, agent mode | yes | **yes** | **yes** | none |
| K2 | ACP, no `additionalDirectories`, agent mode | yes | **yes** | **yes** | none |
| K3, K4 | A mistake in my loop passed wrong arguments; both hung and were killed with no result. Counted as spent. | | | | |
| K5 | ACP with `additionalDirectories: [X]`, mode set to `ask` | yes | no: "Ask mode blocks edits", file unchanged | **yes** | none |
| K6 | `agent -p --mode ask --trust --add-dir X` | yes | no: "Ask mode is active", file unchanged | **yes** | n/a |

K1 and K2 are the same: the field changed nothing, because the folder was already reachable.

## Answers per harness

**Claude Code.** Option: `--add-dir <path>`, once for each folder. Worked: yes (C2, C3). Read: no prompt. Edit: only when the permission mode allows edits; in `default` mode `-p` refused it (C1). Isolation flags: `--restricted` confines the file tools to the working folder plus `--add-dir` folders, so the flag is what makes an ungranted folder unreachable (C3 against C4), and the extra folder must be given with `--add-dir` or the file tools cannot reach it at all (C4). An ungranted folder stayed out of reach in every run: asked for by Read it was refused, and by `cat` it was refused. **Read-only holds:** with Lobby's read-only flags an edit by the file tools (C5) and a shell write (C7) were both refused. **It does not hold** if edits or the shell are allowed: `Bash` with `acceptEdits` wrote to the folder (C6), as it would to the working folder. A read-only folder is therefore only as read-only as the session's mode.

**Cursor.** Option: none found for protocol mode. The command line has `--add-dir`, and the ACP field `additionalDirectories` is not advertised and changed nothing. But the question that matters is the other one: nothing confines Cursor to its working folder. In agent mode it read and edited a folder it was not given (K2) and read the ungranted folder (K1, K2, K5, K6), and no permission request reached the client. **Read-only holds** for edits in `ask` mode (K5, K6), but not for reads: the ungranted folder was read in `ask` mode.

## What this means for Task 73

A microapp's granted folders can be given to Claude Code with `--add-dir`. For Cursor, "a folder not granted stays out of reach" cannot be promised: any Cursor task, with or without folders, can read any file the person's account can. That is a gap in every Cursor task Lobby starts, not only those with folders. Stopped here for the product owner: a microapp set to Cursor would run with its granted folders but no isolation, or Cursor would be refused for a microapp that holds a folder, or Cursor's tasks would be limited some other way not found here.

## Not verified

1. One sample per case; the model chose its own tool in some runs (C1 used the shell). Model behaviour in the refused cases is the harness's message, which is quoted.
2. Interactive sessions and the desktop apps were not run. In an interactive Claude Code session `--add-dir` for a folder outside workspace trust asks the person first (docs); `-p` cannot show that.
3. Claude Code's `additionalDirectories` setting and `blockReadsOutsideWorkingDirectories` were not tried, because they are settings files.
4. Cursor: whether any Cursor setting, sandbox mode (`--sandbox`), or permission file confines it was not tried; K3 and K4 gave no result. Cursor's agent mode in `-p` and permission prompts in agent mode with a mode other than the default were not seen: no permission request arrived in any ACP run.
5. Symbolic links out of a granted folder, a granted folder that is itself inside the ungranted one, and folder names with spaces were not tried.
6. `--add-dir` was not tried with Lobby's other flags (`--mcp-config`, the approval tool); C5 omitted the approval tool and used `--permission-prompts none`.
7. The Cursor protocol notes rest on the agent's own `initialize` reply and the protocol's page, not on Cursor's documentation.
