# Deploying a relay

This guide takes a person with their own cloud account from the relay's image to a `wss://` address and an access key typed into Lobby's settings. Lobby uses the main relay unless the person types in their own ([main-relay.md](main-relay.md)). The relay itself, its variables and its log are in [relay/README.md](../../relay/README.md); what it says to Lobby is [the wire](protocol.md).

Throughout, `relay.example.com` stands for the relay's name and `/srv/lobby-relay` for a folder on the machine that runs it.

## 1. Get the image

There is no published image. Build it from a clone of this repository, from the repository's root:

```bash
docker build -t lobby-relay relay/
```

It holds one file, the statically linked `lobby-relay` program, and runs as user and group `65532`, which is not root. It listens on port 8787 on every interface inside the container. It sets no limit, access key or certificate: each keeps the relay's default until you set it.

To run it on a machine of your own, build it there, or build it on your computer and copy it across with `docker save lobby-relay | ssh <machine> docker load`. To run it on a container host, tag it and push it to a registry of your own, then point the host at that copy:

```bash
docker tag lobby-relay <your registry>/lobby-relay
docker push <your registry>/lobby-relay
```

Build for the machine's processor: a computer with an Arm processor building for a cloud machine with an Intel or AMD one adds `--platform linux/amd64` to `docker build`.

## 2. Where to run it

Run it on a virtual machine, or on a host that keeps one long-lived container running. Run exactly one instance, and keep it running.

The relay keeps every session in memory, in one process. A second instance does not share them: a guest sent to the other one finds no session. A host that scales to zero when nobody is connected, or replaces the container while sessions are open, ends every session it held.

## 3. Hosts that do not fit

- **Hosts that run code as short-lived functions**, such as Vercel Functions. A function has a maximum duration, and its WebSocket ends with it, after a few minutes. A session lasts as long as people play.
- **Hosts that cap a request's length**, such as Google Cloud Run, which closes a WebSocket after at most 60 minutes, however busy it is.
- **Anything that runs more than one copy behind a balancer.** Sessions are in memory, so the copies cannot share them (section 2).

## 4. The access key

With no access key, anyone who finds the relay can open sessions on it, up to its limits. Set one:

```bash
sudo install -d -m 0700 /srv/lobby-relay
sudo sh -c 'umask 077; printf "LOBBY_RELAY_ACCESS_KEY=%s\n" "$(openssl rand -hex 32)" > /srv/lobby-relay/env'
sudo chmod 600 /srv/lobby-relay/env
```

That is a random key of 64 hex characters, in an env file only root can read. Pass it to the container with `--env-file /srv/lobby-relay/env`, never with `-e LOBBY_RELAY_ACCESS_KEY=…` on a command line: the shell's history keeps the line, and every account on the machine can read a command line in the process list while it runs. The key has to be long and random because the relay puts no limit on how often an address may guess it ([relay/README.md](../../relay/README.md)).

Only the person who hosts sessions types the key into Lobby (section 8). A guest needs only the invitation: joining needs no key.

## 5. The relay's own TLS

The relay does its own TLS. Given a certificate and its key, it serves `wss://` only, and it reads both files again when it gets `SIGHUP`, so a renewed certificate takes effect with no restart and no session dropped.

These steps get a certificate from Let's Encrypt, a free certificate authority, with `certbot`. Point `relay.example.com` at the machine first, and open ports 80 and 443 to it: `certbot` answers the authority's check on port 80, and the relay is reached on port 443.

### A folder the relay can read

`certbot`'s own files belong to root, and its `live/` folder holds only links into `archive/`. Neither works from inside the container, whose user is `65532`. So copy the two files into a folder of their own, owned by that user. This script does the copy, then tells a running relay to read them again:

```bash
sudo install -d -m 0700 -o 65532 -g 65532 /srv/lobby-relay/tls
sudo tee /usr/local/bin/lobby-relay-certificate > /dev/null <<'EOF'
#!/bin/sh
# Copies the certificate certbot has just issued or renewed to where the relay's user can read it,
# then tells a running relay to read it again.
set -eu
install -m 0644 -o 65532 -g 65532 "$RENEWED_LINEAGE/fullchain.pem" /srv/lobby-relay/tls/fullchain.pem
install -m 0600 -o 65532 -g 65532 "$RENEWED_LINEAGE/privkey.pem" /srv/lobby-relay/tls/privkey.pem
if [ -n "$(docker ps -q --filter name='^lobby-relay$')" ]; then
  docker kill --signal=HUP lobby-relay
fi
EOF
sudo chmod 755 /usr/local/bin/lobby-relay-certificate
```

`install` copies what a link points to, not the link.

### The certificate

```bash
sudo certbot certonly --standalone -d relay.example.com --email "$EMAIL" --agree-tos \
  --deploy-hook /usr/local/bin/lobby-relay-certificate
```

Set `EMAIL` to the address the authority should write to about the certificate. `certbot` runs the deploy hook once now, which copies the two files, and keeps it for every renewal. Its scheduled `certbot renew` renews the certificate before it runs out, runs the hook again, and the hook's `docker kill --signal=HUP` makes the relay pick up the new certificate.

### Run it

```bash
docker run -d --init --name lobby-relay --restart unless-stopped \
  --env-file /srv/lobby-relay/env \
  -v /srv/lobby-relay/tls:/tls:ro \
  -e LOBBY_RELAY_CERT=/tls/fullchain.pem -e LOBBY_RELAY_KEY=/tls/privkey.pem \
  -p 443:8787 \
  lobby-relay
```

- `-v … :ro` mounts the folder read-only, and `LOBBY_RELAY_CERT` and `LOBBY_RELAY_KEY` name the two files by their paths inside the container. The paths are not secret; the key file's contents never leave the folder.
- `-p 443:8787` publishes the relay on port 443, so Lobby needs no port in the address.
- `--init` matters. Without it the relay is the container's first process, and it installs no handler for `SIGTERM`, so it would ignore `docker stop` until Docker kills it 10 seconds later. With it, a small init process runs first and passes `SIGHUP` and `SIGTERM` on to the relay. It adds nothing to the image.

## 6. The other way: a host or proxy that ends TLS

A container host that gives the service its own `https://` name, or a proxy such as Caddy or nginx in front of the relay, can end TLS instead. Then set no certificate: with neither `LOBBY_RELAY_CERT` nor `LOBBY_RELAY_KEY`, the relay serves plain WebSocket, and the front serves `wss://` to Lobby.

With a proxy on the same machine:

```bash
docker run -d --init --name lobby-relay --restart unless-stopped \
  --env-file /srv/lobby-relay/env \
  -e LOBBY_RELAY_TRUST_FORWARDED=1 \
  -p 127.0.0.1:8787:8787 \
  lobby-relay
```

- **The addresses the limits count.** Behind a front, every connection comes from the front's address, so one address's limits would cover everyone. `LOBBY_RELAY_TRUST_FORWARDED=1` makes the relay count each connection toward the last address in its `X-Forwarded-For` header instead. Set it only when the front sets that header and the relay's port is reachable only through the front, as `-p 127.0.0.1:8787:8787` does here. Otherwise anyone can connect to the relay directly and claim any address.
- **WebSocket upgrades.** The front must pass the WebSocket upgrade through to the relay.
- **Idle connections.** The front must keep an idle connection open for longer than 60 seconds, the relay's own limit for a connection that sends nothing (`LOBBY_RELAY_IDLE_SECONDS`). A front that closes them sooner ends sessions the relay would keep; nginx, for one, closes them after 60 seconds unless `proxy_read_timeout` is raised.

## 7. Check it

```bash
docker logs lobby-relay
```

The first line is `lobby-relay listening on 0.0.0.0:8787 for wss://` with a certificate, or `lobby-relay listening on 0.0.0.0:8787` without one. A relay that cannot start says why in one line that names the variable at fault. The other lines are listed in [what it logs](../../relay/README.md#what-it-logs).

## 8. Lobby's settings

In Lobby's settings for shared sessions, type two things:

- **The relay's address**, such as `wss://relay.example.com`. No port is needed when the relay is on 443. Lobby accepts an address only if it starts with `wss://`, names a public host (not a private, loopback or local one), has no user name or password, and has no query and no fragment.
- **The access key**, the part of `/srv/lobby-relay/env` after `LOBBY_RELAY_ACCESS_KEY=`.

Guests need neither: the invitation carries the relay's address.

## 9. What the relay's operator can and cannot see

Whoever runs the relay, you included, can see:

- each connection's network address, when it connects and for how long;
- how much each connection sends;
- how many people are in each session;
- the session ids and resume tokens the relay holds in memory while a session lasts;
- the access key a host sends.

They cannot see what any message says. Each one is sealed with a key that travels only in the invitation and never reaches the relay, and the relay forwards the sealed bytes without opening them. Its log holds no session id, token or payload ([what it logs](../../relay/README.md#what-it-logs)), and it writes nothing to disk. This is the metadata row of [the threat model](../security/threat-model.md).

## 10. Changing the limits

The relay's limits per address, per session and per connection keep their defaults unless you set them. Each is a variable in [the table in relay/README.md](../../relay/README.md#with-wss); pass them in the env file with the access key.
