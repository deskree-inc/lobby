#!/bin/sh
# Runs a relay of your own on this server. The guide is docs/relay/deploy.md.
set -eu

usage() {
  cat <<'TEXT'
Runs a Lobby relay of your own on this server.

  ./relay.sh start <name>          start it, such as: ./relay.sh start relay.example.com
  ./relay.sh start <name> --open   the same, with no access key: anyone who finds it can use it
  ./relay.sh start                 start it again after a stop
  ./relay.sh show                  check that it answers, and show what to type into Lobby
  ./relay.sh new-key               replace the access key, or give an open relay one
  ./relay.sh update                get the newest version and run it
  ./relay.sh stop                  stop it, and keep its settings
  ./relay.sh remove                stop it, and delete its key, certificate and program

start, new-key, update, stop and remove end the sessions open on the relay.
TEXT
}

fail() {
  printf '%s\n' "$@" >&2
  exit 1
}

saved() { # the value of one line of .env, or nothing
  [ ! -f .env ] || sed -n "s/^$1=//p" .env
}

random_key() { # 64 hex characters
  od -An -tx1 -N32 /dev/urandom | tr -d ' \n'
}

# Writes the name and the key, and keeps any other line, such as a limit of your own.
save() { # name, key or nothing
  umask 077
  {
    printf 'RELAY_NAME=%s\n' "$1"
    [ -z "$2" ] || printf 'LOBBY_RELAY_ACCESS_KEY=%s\n' "$2"
    [ ! -f .env ] || grep -v -e '^RELAY_NAME=' -e '^LOBBY_RELAY_ACCESS_KEY=' .env || true
  } > .env.new
  mv .env.new .env
}

need_docker() {
  command -v docker > /dev/null || fail "This needs Docker, which is not installed: https://docs.docker.com/engine/install/"
  docker compose version > /dev/null 2>&1 || fail "This needs Docker's Compose plugin: https://docs.docker.com/compose/install/linux/"
  docker info > /dev/null 2>&1 || fail "Docker is not running, or needs an administrator. Try again with sudo: sudo ./relay.sh ${1:-start}"
  command -v curl > /dev/null || fail "This needs curl, to check that the relay answers."
}

need_settings() {
  [ -n "$(saved RELAY_NAME)" ] || fail "There is no relay here yet. Start one: ./relay.sh start relay.example.com"
}

# Connects as Lobby does: over TLS with a certificate this machine trusts, asking for a WebSocket. 101 is the relay's yes.
answers() {
  code=$(curl --silent --http1.1 --max-time 5 --output /dev/null --write-out '%{http_code}' \
    --header 'Connection: Upgrade' --header 'Upgrade: websocket' --header 'Sec-WebSocket-Version: 13' \
    --header 'Sec-WebSocket-Key: bG9iYnktcmVsYXktbG9vaw==' "https://$1/" || true)
  [ "$code" = 101 ]
}

tell() { # what to type into Lobby
  key=$(saved LOBBY_RELAY_ACCESS_KEY)
  printf '\nIn Lobby, open Settings, Relay, choose Custom relay and type:\n\n  Address     wss://%s\n' "$1"
  if [ -z "$key" ]; then
    printf '  Access key  leave it empty\n\nThis relay is open: anyone who finds it can start sessions on it.\n'
  elif [ -t 1 ]; then
    printf '  Access key  %s\n\nGive the key only to people who may start sessions. Joining one needs just the invitation.\n' "$key"
  else
    # Not a person's screen but a file or a log, where the key must not stay.
    printf '  Access key  run ./relay.sh show in a terminal to see it\n'
  fi
}

run() {
  name=$(saved RELAY_NAME)
  echo "Building the relay. The first time takes a few minutes."
  docker compose build --quiet relay
  docker compose up --detach --remove-orphans
  printf 'Waiting for the certificate and the relay'
  tries=0
  until answers "$name"; do
    tries=$((tries + 1))
    if [ "$tries" -ge 30 ]; then
      printf '\n\n'
      docker compose logs --no-log-prefix --tail 5 relay >&2
      docker compose logs --no-log-prefix front 2>&1 | grep -E '"level":"(error|warn)"|^Error' | tail -n 5 >&2 || true
      fail "" "wss://$name does not answer yet. The lines above say why, when the relay or its certificate is the cause. Check that:" \
        "  - $name points at this server, and nowhere else;" \
        "  - ports 80 and 443 are open to the internet, in this server's firewall and at your cloud provider;" \
        "  - no other program on this server uses port 80, 443 or 8787." \
        "It keeps trying by itself. Look again with: ./relay.sh show"
    fi
    printf '.'
    sleep 3
  done
  printf '\nThe relay is running, and starts again by itself when the server does.\n'
  tell "$name"
}

start() {
  name='' open=''
  for word in "$@"; do
    case $word in
      --open) open=1 ;;
      -*) fail "relay.sh does not know $word." ;;
      *) [ -z "$name" ] || fail "Give one name." ; name=$word ;;
    esac
  done
  if [ -z "$name" ]; then
    need_settings
    name=$(saved RELAY_NAME)
  fi
  name=${name#wss://} name=${name#https://} name=${name%/}
  name=$(printf %s "$name" | tr '[:upper:]' '[:lower:]')
  printf %s "$name" | grep -Eq '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$' ||
    fail "$name is not a name the relay can have. Use one of your domain's, such as relay.example.com."
  getent hosts "$name" > /dev/null ||
    fail "$name does not point anywhere yet. Where your domain is managed, add an A record for it with this server's public address, wait a few minutes and run this again."

  key=$(saved LOBBY_RELAY_ACCESS_KEY)
  if [ -n "$open" ]; then
    key=''
  elif [ -z "$key" ] && [ -z "$(saved RELAY_NAME)" ]; then
    key=$(random_key)
  fi
  save "$name" "$key"
  run
}

new_key() {
  need_settings
  save "$(saved RELAY_NAME)" "$(random_key)"
  run
}

show() {
  need_settings
  name=$(saved RELAY_NAME)
  if answers "$name"; then
    echo "The relay answers at wss://$name."
  else
    echo "The relay does not answer at wss://$name. If it is stopped, start it: ./relay.sh start"
  fi
  tell "$name"
}

update() {
  need_settings
  git pull --ff-only
  docker compose build --quiet --pull relay
  docker compose pull --quiet front
  docker compose rm --stop --force front   # made again below, since its settings file may be newer too
  exec ./relay.sh start             # the script itself may be newer now
}

remove() {
  need_settings
  printf 'Delete this relay, its access key and its certificate? Type yes: '
  read -r answer || answer=''
  [ "$answer" = yes ] || fail "" "Nothing was removed."
  docker compose down --volumes
  docker image rm lobby-relay > /dev/null 2>&1 || true
  rm -f .env
  echo "The relay is gone. This folder and Caddy's image are left."
}

main() {
  cd "$(dirname "$0")"
  [ ! -f .env ] || [ -r .env ] || fail "These settings belong to an administrator. Try again with sudo: sudo ./relay.sh ${1:-show}"
  command=${1:-help}
  [ $# -eq 0 ] || shift
  case $command in
    start) need_docker start; start "$@" ;;
    show) need_docker show; show ;;
    new-key) need_docker new-key; new_key ;;
    update) need_docker update; update ;;
    stop) need_docker stop; need_settings; docker compose stop ;;
    remove) need_docker remove; remove ;;
    help | --help | -h) usage ;;
    *) usage >&2; exit 1 ;;
  esac
}

# On one line, so the shell has read all of it before an update changes this file.
main "$@"; exit
