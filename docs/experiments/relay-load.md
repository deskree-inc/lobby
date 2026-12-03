Result: FAIL: the 99th percentile passed 100 ms first; 7,000 connections is the largest count that passes

# The relay's load test

**What it is:** plan Task 85 of the stage 4 plan. `relay/src/bin/load.rs` runs a relay on loopback with the per-address limits lifted, opens sessions of 1 host and 7 guests, has each guest send a small `fast` frame ten times a second for 30 seconds, and prints the connections held, the messages lost, the delay from guest to host and the relay's peak memory. The capacity target of decision 2 and ADR 0027 is 10,000 connections at once on a machine with 2 processors and 2 GB of memory; it passes when every connection is held and the 99th percentile of the delay stays under 100 ms. The operator's addition, a flood of TLS handshakes against a `wss://` relay, is measured under [its own heading](#the-tls-handshake-flood) and does not change the result line.

Run on 2026-12-03 (UTC) by the factory builder, unattended, one run at a time, from `relay/` with a release build.

- **Machine:** MacBook Pro, Model Identifier Mac14,9, Chip Apple M2 Pro, 10 cores (6 performance and 4 efficiency; `sysctl -n hw.ncpu` gives 10), Memory 32 GB (from `system_profiler SPHardwareDataType`), macOS 26.3, build 25D125 (from `sw_vers`).
- **Open-file limit:** `ulimit -n 20000`, set in the shell that ran each command and for that shell only. No system setting was changed.

## The result

The 10,000-connection run held every connection and lost no message, but its 99th percentile was 199.7 ms, over the 100 ms bar. Searching down in steps of 1,000 connections, with 8 connections to a session as in the target run: 5,000 and 7,000 connections pass, and 8,000 fails on the 99th percentile (142.2 ms). Every run held every connection, so the 99th percentile gave way first. **7,000 connections is the largest count that passes.** Whether to change the target is the product owner's decision.

The relay's peak memory in the 10,000-connection run was 1,341.1 MB, under the target's 2 GB. Per connection it is close to constant: 137.1 MB at 1,000 connections and 1,341.1 MB at 10,000.

## How the run was held to the target

- **Processors:** the relay ran in a process of its own, started by the load program, with a tokio runtime of exactly 2 worker threads, to stand for the target's 2 processors. The processors themselves could not be capped: the 10 cores of the machine were shared by the relay, the load program's clients (all 10,000 connections and their timers, in the parent process) and whatever else was running.
- **Memory:** the machine's memory could not be capped at 2 GB, so the relay's peak memory is compared with 2 GB instead. It is the largest resident size of the relay's process, read with `ps -o rss= -p <pid>` every 200 ms from the relay's start until it was stopped. It counts the relay alone, not the clients.
- **Limits:** the relay ran `serve_with` with `sessions_per_address` and `connections_per_address` at `u32::MAX` and `Tuning.joins_per_address` at `u32::MAX`, since every client shares 127.0.0.1. Every other limit kept its default: 16 participants a session, 64 KB a message, 1 MB a second, 60 seconds of silence.
- **Clients:** every connection sets `TCP_NODELAY`. The guests' sends are spread evenly over each tenth of a second. Each connection sends `{"t":"ping"}` every 15 seconds. After the 30 seconds the guests stop and the program waits 2 seconds before it counts; every frame sent and not received counts as lost. The delay is from the guest's send to the host's read, both in the load program's process, so it includes the time the clients waited for a processor.

## The machine's load

No other job's `factory/checks.sh` was running at the start of any run below: the runs waited until `pgrep -f factory/checks.sh` found none. Other factory jobs' agents were still working on the same machine, and the one-minute load average from `uptime`, taken just before each run, was between 1.66 and 7.02. These numbers are therefore an upper bound on the delay; a quiet machine could do better.

## Step 1: 1,000 connections

Load average 7.02 just before the run.

```
$ cargo run --release --bin load -- --connections 1000 --sessions 125 --seconds 30
connections held: 1000 of 1000
messages sent: 262495
messages received: 262495
messages lost: 0
messages a second: 8750
delay p50: 0.2 ms
delay p99: 1.1 ms
relay peak memory: 137.1 MB
```

Every connection held, no message lost, as step 1 expects.

## Step 2: 10,000 connections, the capacity target

Load average 4.62 just before the run.

```
$ ulimit -n 20000
$ cargo run --release --bin load -- --connections 10000 --sessions 1250 --seconds 30
connections held: 10000 of 10000
messages sent: 2624928
messages received: 2624928
messages lost: 0
messages a second: 87498
delay p50: 1.5 ms
delay p99: 199.7 ms
relay peak memory: 1341.1 MB
```

Every connection held, but the 99th percentile is over 100 ms: the target is not met.

## Step 3: the largest count that passes

Halved to 5,000, then bisected between the largest count that passed and the smallest that failed, in steps of 1,000, each with one session for every 8 connections.

### 5,000 connections: passes

Load average 5.65 just before the run.

```
$ cargo run --release --bin load -- --connections 5000 --sessions 625 --seconds 30
connections held: 5000 of 5000
messages sent: 1312476
messages received: 1312476
messages lost: 0
messages a second: 43749
delay p50: 0.7 ms
delay p99: 3.8 ms
relay peak memory: 672.2 MB
```

### 7,000 connections: passes

Load average 4.90 just before the run.

```
$ cargo run --release --bin load -- --connections 7000 --sessions 875 --seconds 30
connections held: 7000 of 7000
messages sent: 1837387
messages received: 1837387
messages lost: 0
messages a second: 61246
delay p50: 0.7 ms
delay p99: 44.1 ms
relay peak memory: 939.8 MB
```

### 8,000 connections: fails on the 99th percentile

Load average 1.66 just before the run.

```
$ cargo run --release --bin load -- --connections 8000 --sessions 1000 --seconds 30
connections held: 8000 of 8000
messages sent: 2099944
messages received: 2099944
messages lost: 0
messages a second: 69998
delay p50: 1.0 ms
delay p99: 142.2 ms
relay peak memory: 1075.0 MB
```

## The TLS handshake flood

The operator's addition. The program made a CA and a `127.0.0.1` server certificate with `openssl` in a new temp folder of its own (removed at the end), and ran the relay with `serve_tls`, 2 worker threads and the per-address limits lifted as above. `serve_tls` keeps the join cap of 10 joins an address in 10 seconds, so it opened 8 sessions of 1 host and 1 guest over `wss://`, each guest sending as above. It measured them for 30 seconds with no flood, then for 30 seconds while 256 concurrent clients each looped: connect, finish a full TLS handshake trusting the CA (session resumption off, so no handshake is a cheap one), and close with a zero linger so no local port is left in `TIME_WAIT`. A flood client never makes the WebSocket upgrade, so no per-address cap applies to it. Processor use is the relay's CPU time from `ps -o time=` over each phase's wall time; 200 % is both worker threads busy.

Load average 6.04 just before the run.

```
$ ulimit -n 20000
$ cargo run --release --bin load -- --handshake-flood --seconds 30
handshakes: 549496 (failed: 0)
handshakes a second: 18317
relay processor use, quiet: 1 %
relay processor use, flood: 199 %
relay peak memory, flood: 23.2 MB
open sessions, quiet: p50 0.2 ms, p99 0.6 ms, lost 0
open sessions, flood: p50 7.8 ms, p99 36.5 ms, lost 0
open sessions held: 16 of 16
```

**Conclusion:** at 18,317 handshakes a second, with the relay's two worker threads fully busy (199 %), the flood did not starve open sessions: in the flood phase the open sessions' 99th percentile was 36.5 ms, under 100 ms, no message was lost, and all 16 connections were held. It did slow them: the median delay went from 0.2 ms to 7.8 ms and the 99th percentile from 0.6 ms to 36.5 ms. The rate was set by 256 clients on the same machine, whose own share of the processors limited it, so a flood from more machines could be heavier. This is a measurement only: it does not change the `Result:` line, and no limit or protection was changed or added because of it.
