#!/bin/bash
# Experiment 8: the "command" form. The harness starts this as a stdio MCP
# server. It reads Lobby's address from the file `address` beside it (mode
# 0600, written by `node server.mjs setup`) and relays each JSON-RPC line to
# that address with curl, printing the reply as one line.
#
# The address, which holds the secret, never reaches a command line: curl
# reads it as configuration through a /dev/fd pipe (-K), so `ps` shows only
# the curl options. printf is a shell builtin, so it starts no process.
# When Lobby is not reachable, a request gets a JSON-RPC error at once and a
# notification is dropped; the bridge itself keeps running until stdin closes.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
address_file="$here/address"

while IFS= read -r line || [ -n "$line" ]; do
  [ -z "$line" ] && continue
  address="$(cat "$address_file" 2>/dev/null)"
  reply="$(printf '%s' "$line" | curl -sS --fail --connect-timeout 2 --max-time 120 \
    -K <(printf 'url = "%s"\n' "$address") \
    -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
    --data-binary @- 2>/dev/null)"
  status=$?
  # A notification (no "id") gets no reply on stdout.
  case "$line" in *'"id"'*) has_id=1 ;; *) has_id=0 ;; esac
  [ "$has_id" = 0 ] && continue
  if [ $status -ne 0 ] || [ -z "$reply" ]; then
    id="$(printf '%s' "$line" | sed -nE 's/.*"id"[[:space:]]*:[[:space:]]*("[^"]*"|[0-9]+).*/\1/p')"
    printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32000,"message":"Lobby is not running or not reachable"}}\n' "${id:-null}"
  else
    printf '%s\n' "$reply"
  fi
done
