# 0099. A relay of one's own with one command

- **Status:** Accepted, with the pull request that adds it
- **Date:** 2026-12-26
- **Decided by:** the product owner asked, 2026-12-26, in chat, for an easy way to publish, install and deploy a custom relay when one is needed. How it is done is the writer's call
- **Amends:** [0027](0027-the-relay-its-limits-and-its-tls.md) (the relay still does its own TLS, but the setup most people use doesn't rely on it)

## Context

Since 0005 anyone can run their own relay, and since 0055 Lobby has a page to type it in. Getting one took about 13 steps: clone, build, make a folder, make a key, make a second folder with another owner, write a script that copies certificates, install and run `certbot`, start the container with nine options, read its log, and read the key back out of a file. Nearly half were there for the certificate alone.

## Decision

- **`relay/deploy/relay.sh start <name>` does all of it** on a Linux server with Docker, and prints the address and the key to type into Lobby. `show`, `new-key`, `update`, `stop` and `remove` are the rest of its life. It is one shell script over one Compose file, and asks for nothing but the name.
- **Caddy stands in front and holds the certificate.** It gets one, renews it and never needs the relay to read a file or a signal. The relay runs without TLS, reachable only from the same machine, with `LOBBY_RELAY_TRUST_FORWARDED=1`. Caddy is on the machine's own network and not Docker's, so it sees each person's address, IPv6 included, and the limits per address count people.
- **Private unless asked.** `start` makes an access key of 64 hex characters. `--open` leaves it out.
- **The key stays out of command lines, logs and images.** It is in `.env`, mode 0600, which git and the image's build both ignore. The script shows it only on a terminal, never in output that goes to a file.
- **Nothing is claimed that wasn't seen.** The script says the relay runs only after a WebSocket opened at its public name, with a certificate the server itself trusts.
- **For people with no server, `render.yaml`** describes the relay to one container host, Render, which needs no command line and no domain. It keeps one copy, updates only by hand and always has an access key.
- **The relay itself is unchanged.** It still only connects people, and stores nothing.
- **An image can be published, and isn't yet.** `.github/workflows/relay-image.yml` builds and checks it on Intel and Arm, when someone starts it (0096), and publishes only when they tick Publish. Publishing is the product owner's decision.

## Alternatives considered

- **`certbot` in a container, and the relay's own TLS.** Keeps 0027's shape. Refused: the relay cannot start before its first certificate, the files need another owner, and a second container has to reach the relay's process to say that they changed. That is three things to go wrong at a renewal, months later, with nobody watching.
- **A certificate client inside the relay.** The one program 0027 wanted. Refused for now: it adds crates, which 0027 leaves to the product owner, and makes the relay write to disk.
- **A script piped from the web into a shell.** One line fewer. Refused: it asks people to run what they haven't seen, on a machine that faces the internet.
- **Fly.io in place of Render.** It fits too, and needs its command-line program. **Railway** documents no address header that the relay reads.
- **A guide link, and one paste for both fields, on Lobby's Relay page.** Left for the product owner: 0055 settled that page row by row.

## Consequences

- **Two steps on the server** and two fields in Lobby. The certificate, the key and restarts look after themselves.
- **Caddy is a second program to trust and update.** `update` gets its newest 2.x with the relay's. It ends TLS, so on that machine it sees what the relay sees: addresses, sizes, the access key and sealed messages.
- **A server that already has a website** on ports 80 and 443 needs the steps in [by-hand.md](../relay/by-hand.md).
- **The first start compiles the relay,** about a minute on one processor and under 500 MB of memory. A published image would remove that, and the clone could then be two files.
- `main` is what `update` fetches, so a fault in the relay on `main` reaches the people who update.

## What was tested

On Linux, with two real Lobbys: the setup from a fresh clone, hosting, joining, a change passing both ways, a wrong key and a missing one refused, addresses counted apart and a made-up `X-Forwarded-For` ignored, a restart of Docker, an update, a taken port, stop and removal. The certificate came from a test authority on the same machine over the same protocol. Caddy was Ubuntu's 2.6.2 and the relay was built outside the Dockerfile, since the test machine could not reach Docker Hub.

Not tested: a real domain with Let's Encrypt, the official Caddy image, IPv6, Render, and the workflow.

## Revisit when

- The image is published: `compose.yaml` then names it in place of `build`.
- People ask for a host that isn't Render, or Render's file turns out not to work.
