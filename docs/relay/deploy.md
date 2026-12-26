# Running a relay of your own

Lobby uses [the main relay](main-relay.md) unless you type in another, so most people need none of this. Run your own when you want nobody else to see who connects and when ([what a relay's operator can see](#what-the-relays-operator-can-and-cannot-see)), or want other limits than the main relay's.

There are three ways:

- **[On a server](#on-a-server):** one command, for a server with Docker and a name of your own.
- **[Without a server](#without-a-server):** a container host runs it for you, and gives it a name.
- **[By hand](by-hand.md):** the same relay with your own certificate, proxy or container setup.

## On a server

You need:

- a Linux server that stays on, with 1 GB of memory and [Docker](https://docs.docker.com/engine/install/), its Compose plugin included;
- a name that points at it, such as `relay.example.com`. Where your domain is managed, add an A record with the server's public address;
- ports 80 and 443 open to the internet, and used by nothing else on that server.

On the server:

```bash
git clone --depth 1 https://github.com/deskree-inc/lobby
cd lobby/relay/deploy
./relay.sh start relay.example.com
```

If your account there needs an administrator's rights for Docker, put `sudo` in front of `./relay.sh`, here and below.

It builds the relay, which takes a minute or a few, makes an access key, gets a certificate from Let's Encrypt, starts everything and waits until the relay answers at its name. Then it prints what to type into Lobby:

```
In Lobby, open Settings, Relay, choose Custom relay and type:

  Address     wss://relay.example.com
  Access key  (64 letters and digits)
```

In Lobby, press **Save**, then **Check**: it says Connected. Only people who start sessions need the key. A guest needs only the invitation, which carries the relay's address.

The relay starts again by itself when the server restarts, and its certificate renews by itself.

### Looking after it

| In `lobby/relay/deploy` | What it does |
|---|---|
| `./relay.sh show` | Checks that it answers, and shows the address and key again |
| `./relay.sh new-key` | Replaces the access key, for when someone who had it leaves. Type the new one into Lobby |
| `./relay.sh update` | Gets the newest version and runs it |
| `./relay.sh stop` | Stops it and keeps its settings. `./relay.sh start` starts it again |
| `./relay.sh remove` | Deletes the relay, its key and its certificate, after asking |

The relay keeps sessions in memory only, so `start`, `new-key`, `update`, `stop` and `remove` end the ones that are open. A renewed certificate ends none.

### A private relay or an open one

With its access key, only people who have the key can start sessions. That is what a team wants, and what `start` makes.

`./relay.sh start relay.example.com --open` makes one with no key: anyone who finds it can start sessions on it, up to its limits. `./relay.sh new-key` makes an open relay private again.

The key and the name are in `.env` beside the script, which only the account that ran it can read. The relay's other settings, such as how many sessions one address may hold, are the variables of [relay/README.md](../../relay/README.md#with-wss). Put one on a line of its own in `.env`, then run `./relay.sh start`.

### When it doesn't answer

`start` says so after a minute and a half, with the messages that say why. It is nearly always one of these:

- **The name doesn't point at the server.** A new record can take a while to be seen everywhere. If the name has an AAAA record too, that must be the server's own IPv6 address.
- **Port 80 or 443 is closed.** Cloud providers have a firewall of their own, apart from the server's.
- **Another program uses port 80 or 443,** such as a website on the same server. Give the relay a server of its own, or put it [behind that website's proxy](by-hand.md#a-host-or-proxy-that-ends-tls).

It keeps trying by itself, so once the cause is gone `./relay.sh show` says that it answers.

### What it runs

Two containers, set out in [`compose.yaml`](../../relay/deploy/compose.yaml): the relay, reachable only from the server itself, and [Caddy](https://caddyserver.com) in front of it, which holds the certificate. Caddy tells the relay each person's address, so that [the limits](protocol.md#the-limits) count people and not Caddy, and it logs no connection. Getting the certificate accepts Let's Encrypt's terms for you, as any program that asks for one does.

## Without a server

[Render](https://render.com) builds the relay from this repository, keeps one copy of it running and gives it a name with a certificate. You need an account there, and its smallest paid plan.

1. Open [Deploy to Render](https://render.com/deploy?repo=https://github.com/deskree-inc/lobby) and approve what it lists: one service, `lobby-relay`.
2. When it is live, copy its address from the top of its page, and `LOBBY_RELAY_ACCESS_KEY` from its **Environment** page.
3. In Lobby, open **Settings**, **Relay**, choose **Custom relay**, and type the address with `wss://` in place of `https://`, and the key.

[`render.yaml`](../../render.yaml) is what Render reads. It was written from Render's documentation in December 2026 and nobody has yet run it there.

- **Updating it:** on the service's page, **Manual Deploy**. It never updates by itself, because an update ends the sessions that are open. Render's own maintenance can do that too.
- **The limits count everyone together.** Render's proxy stands between people and the relay, and doesn't say reliably who is who. So the file raises the limits per address, and the access key is what keeps strangers out. Don't take the key away.

### Other hosts

Any host fits that keeps **exactly one** copy of a container running and lets a WebSocket stay open. The relay keeps every session in memory: a second copy doesn't know the first one's sessions, and a copy that is stopped or replaced ends them. [By hand](by-hand.md#a-host-or-proxy-that-ends-tls) says how to set one up.

These don't fit:

- **Hosts that run code as short-lived functions**, such as Vercel Functions. A WebSocket ends with its function, after a few minutes.
- **Hosts that cap a request's length**, such as Google Cloud Run, which closes a WebSocket after at most 60 minutes, however busy it is.
- **Hosts that stop the container when nobody is connected**, as many free plans do, or that run several copies behind a balancer, unless you can turn that off.

## What the relay's operator can and cannot see

Whoever runs the relay, you included, can see:

- each connection's network address, when it connects and for how long;
- how much each connection sends;
- how many people are in each session;
- the session ids and resume tokens the relay holds in memory while a session lasts;
- the access key a host sends.

They cannot see what any message says. Each one is sealed with a key that travels only in the invitation and never reaches the relay, and the relay forwards the sealed bytes without opening them. Its log holds no session id, token or payload ([what it logs](../../relay/README.md#what-it-logs)), and it writes nothing to disk. This is the metadata row of [the threat model](../security/threat-model.md).
