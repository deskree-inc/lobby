#!/bin/sh
# Experiment 12: what `claude -p --output-format stream-json` prints with --include-partial-messages.
# Runs the installed claude once in a new temp folder that holds one made-up file, read-only, and writes what it
# printed to captured/out.ndjson (git-ignored). Touches no harness settings file.
set -eu
K="$(cd "$(dirname "$0")" && pwd)"
W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT
printf 'The kettle is on the second shelf.\n' > "$W/note.txt"
mkdir -p "$K/captured"
cd "$W"
echo "Say one short sentence that you will read a file. Then read note.txt with your Read tool. Then say in one sentence what it says." \
  | claude -p --output-format stream-json --verbose --include-partial-messages \
      --restricted --tools "Bash,Read,Edit,Write,Glob,Grep" --allowedTools Read Glob Grep --permission-prompts none \
  > "$K/captured/out.ndjson"
claude --version
node "$K/scrub.mjs" "$K/captured/out.ndjson"
