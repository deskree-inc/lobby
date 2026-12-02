#!/bin/bash
# Experiment 8, second bridge: answers the opening exchange itself.
# The harness starts this as a stdio MCP server, one JSON object per line.
#  - initialize: answered here (echoes the protocol version the client asked for)
#  - notifications (no "id"): ignored
#  - tools/list: answered here, with the one tool lobby_ping
#  - tools/call: the address file beside this script is re-read NOW, and the
#    line is relayed to Lobby with curl. If Lobby cannot be reached, a tool
#    result with isError true comes back, not a protocol error, so the harness
#    keeps the server connected.
#  - any other method: JSON-RPC error -32601
# Needs only /bin/bash, sed, awk, cat, printf and /usr/bin/curl. No node, jq or python.
# The address (it holds the secret) reaches curl through a /dev/fd pipe (-K),
# never a command line. "id" and "method" are read from the top-level keys with awk;
# a key with an escape in its name is not handled.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
address_file="$here/address"
PATH=/usr/bin:/bin:$PATH

TAB="$(printf '\t')"
SCAN='
function scan(s,   n,i,c,d,j,k,v,val,depth,instr,esc,prev) {
  n = length(s); i = 1; depth = 0; instr = 0; esc = 0; prev = ""
  while (i <= n) {
    c = substr(s, i, 1)
    if (instr) { if (esc) esc = 0; else if (c == "\\") esc = 1; else if (c == "\"") instr = 0; i++; continue }
    if (c == "\"") {
      if (depth == 1 && (prev == "{" || prev == ",")) {
        j = i + 1; k = ""
        while (j <= n && (d = substr(s, j, 1)) != "\"") { k = k d; j++ }
        i = j + 1
        while (substr(s, i, 1) ~ /[ \t:]/) i++
        if (k == "id" || k == "method") {
          if (substr(s, i, 1) == "\"") {
            j = i + 1
            while (j <= n && substr(s, j, 1) != "\"") { if (substr(s, j, 1) == "\\") j++; j++ }
            val = substr(s, i, j - i + 1); i = j + 1
          } else {
            j = i
            while (j <= n && substr(s, j, 1) !~ /[,} \t]/) j++
            val = substr(s, i, j - i); i = j
          }
          if (k == "id") ID = val; else { sub(/^"/, "", val); sub(/"$/, "", val); METHOD = val }
          prev = "v"; continue
        }
        prev = ":"; continue
      }
      instr = 1; prev = "s"; i++; continue
    }
    if (c == "{" || c == "[") depth++
    else if (c == "}" || c == "]") depth--
    if (c !~ /[ \t]/) prev = c
    i++
  }
}
{ scan($0); printf "%s\t%s", ID, METHOD }
'

TOOLS='{"tools":[{"name":"lobby_ping","description":"Experiment 8: returns the time on the machine Lobby runs on.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}}]}'

while IFS= read -r line || [ -n "$line" ]; do
  [ -z "$line" ] && continue
  # id and method are top-level keys. The harness writes "id" after the nested
  # "params", so a scanner that tracks nesting and strings is needed (awk is
  # in /usr/bin on every Mac); sed alone read the wrong place in run 1.
  parsed="$(printf '%s' "$line" | awk "$SCAN")"
  id="${parsed%%$TAB*}"
  method="${parsed#*$TAB}"
  [ -z "$id" ] && continue   # a notification: no reply
  case "$method" in
    initialize)
      pv="$(printf '%s' "$line" | sed -nE 's/.*"protocolVersion"[[:space:]]*:[[:space:]]*"([^"]*)".*/\1/p')"
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"%s","capabilities":{"tools":{}},"serverInfo":{"name":"lobby","version":"0.0.0"}}}\n' "$id" "${pv:-2025-06-18}"
      ;;
    ping)
      printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id"
      ;;
    tools/list)
      printf '{"jsonrpc":"2.0","id":%s,"result":%s}\n' "$id" "$TOOLS"
      ;;
    tools/call)
      address="$(cat "$address_file" 2>/dev/null)"
      reply=""
      if [ -n "$address" ]; then
        reply="$(printf '%s' "$line" | curl -sS --fail --connect-timeout 2 --max-time 120 \
          -K <(printf 'url = "%s"\n' "$address") \
          -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
          --data-binary @- 2>/dev/null)"
        [ $? -ne 0 ] && reply=""
      fi
      if [ -z "$reply" ]; then
        printf '{"jsonrpc":"2.0","id":%s,"result":{"isError":true,"content":[{"type":"text","text":"Lobby is not running or not reachable"}]}}\n' "$id"
      else
        printf '%s\n' "$reply"
      fi
      ;;
    *)
      printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32601,"message":"method not found"}}\n' "$id"
      ;;
  esac
done
