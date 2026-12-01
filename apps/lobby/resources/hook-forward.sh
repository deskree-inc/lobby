#!/bin/sh
CONF="$(dirname "$0")/ingest-$1.conf"
[ -r "$CONF" ] || exit 0
curl -q -s -m 1 --noproxy '*' -K "$CONF" -X POST -H 'content-type: application/json' --data-binary @- >/dev/null 2>&1
exit 0
