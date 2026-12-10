import { describe, expect, it } from "vitest";
import { parseLsof, parsePs, portsOf, seconds, trees, type Started } from "./scan";

// Made-up processes under a made-up home folder: a terminal's shell running `pnpm dev`, which runs node on 5173;
// a server Lobby started; one in Library; one outside the home folder; and Lobby itself under launchd.
const HOME = "/Users/person";
const PS = [
  "    1     0   1000   0.0 10-00:00:00 /sbin/launchd",
  "  100     1  20000   0.0    05:00:00 /Applications/Lobby.app/Contents/MacOS/Lobby",
  "  200     1   4000   0.0    03:00:00 -zsh",
  "  201   200   8000   0.0    03:00:00 node /opt/homebrew/bin/pnpm dev",
  "  202   201 400000   4.0    03:00:00 node /Users/person/code/orbit/node_modules/.bin/vite",
  "  300     1 200000   2.0 2-05:00:00 node --inspect src/server.js",
  "  301   300  30000   0.0 2-05:00:00 node worker.js",
  "  400     1  10000   0.0    01:00 /Users/person/Library/Helper/agent",
  "  500     1  10000   0.0    01:00 /usr/local/bin/redis-server",
  "  600   100  10000   0.0    01:00 node /Applications/Lobby.app/ingest.js",
  "  610   100  10000   0.0    01:00 node /work/orbit/node_modules/.bin/vite",
].join("\n");
const LISTEN = ["p202", "n127.0.0.1:5173", "p300", "n*:8080", "n*:9229", "p400", "n127.0.0.1:7000", "p500", "n*:6379", "p600", "n127.0.0.1:4800", "p610", "n127.0.0.1:5180"].join("\n");
const CWDS = ["p202", `n${HOME}/code/orbit`, "p300", `n${HOME}/code/orbit-api`, "p400", `n${HOME}/Library/Helper`, "p500", "n/usr/local/var", "p600", `n${HOME}/code/orbit`, "p610", `n${HOME}/code/orbit`].join("\n");

// When ps answered, in ms: a note in started.json counts for a process that started within 3 s of its time.
const NOW = 1_800_000_000_000;
const startedAt = (etimeSeconds: number) => NOW - etimeSeconds * 1000;

const run = (started = {}) => trees({
  ps: parsePs(PS), listening: parseLsof(LISTEN),
  cwds: new Map([...parseLsof(CWDS)].map(([pid, names]) => [pid, names[0]])),
  started, home: HOME, self: 100, cores: 2, now: NOW,
});

// The recorded output with more processes, listeners and folders added.
const runWith = (more: { ps?: string[]; listen?: [number, string[]][]; cwds?: [number, string][]; started?: Record<string, Started> }) => trees({
  ps: parsePs([PS, ...(more.ps ?? [])].join("\n")),
  listening: new Map([...parseLsof(LISTEN), ...(more.listen ?? [])]),
  cwds: new Map([...[...parseLsof(CWDS)].map(([pid, names]) => [pid, names[0]] as [number, string]), ...(more.cwds ?? [])]),
  started: more.started ?? {}, home: HOME, self: 100, cores: 2, now: NOW,
});

describe("scan", () => {
  it("reads elapsed times, memory and ports", () => {
    expect(seconds("2-05:00:00")).toBe(2 * 86_400 + 5 * 3_600);
    expect(seconds("01:00")).toBe(60);
    expect(parsePs(PS).get(202)?.rss).toBe(400_000 * 1024);
    expect(portsOf(["*:8080", "127.0.0.1:9229", "[::1]:8080"])).toEqual([8080, 9229]);
  });

  it("scan reads ports, folders and trees from recorded output", () => {
    const vite = run().find((r) => r.ports.includes(5173));
    // pnpm and node are part of the server; the terminal's own shell is not.
    expect(vite?.pid).toBe(201);
    expect(vite?.pids.sort()).toEqual([201, 202]);
    expect(vite?.cwd).toBe(`${HOME}/code/orbit`);
    expect(vite?.command).toBe("node /opt/homebrew/bin/pnpm dev");
    const api = run().find((r) => r.pid === 300);
    expect(api?.ports).toEqual([8080, 9229]);
    expect(api?.pids.sort()).toEqual([300, 301]);
    expect(api?.age).toBe(2 * 86_400 + 5 * 3_600);
    expect(api?.cpu).toBe(1);
  });

  it("a process outside the home folder or in Library is not listed", () => {
    const pids = run().map((r) => r.pid);
    expect(pids).not.toContain(400);
    expect(pids).not.toContain(500);
  });

  it("Lobby and what it runs are marked as Lobby, never as a server to stop", () => {
    expect(run().find((r) => r.ports.includes(4800))?.self).toBe(true);
    // a server something under Lobby started, an agent's or a command's, is not Lobby's own
    expect(run().find((r) => r.ports.includes(5180))?.self).toBe(false);
    expect(run().find((r) => r.pid === 300)?.self).toBe(false);
  });

  it("a server Lobby started is its own, not Lobby's, while Lobby is its parent", () => {
    const ps = parsePs(`${PS}\n  700   100  50000   0.0    02:00 node server.js`);
    const listening = new Map([...parseLsof(LISTEN), [700, ["127.0.0.1:3000"]]]);
    const cwds = new Map([...parseLsof(CWDS)].map(([pid, names]) => [pid, names[0]] as [number, string]));
    cwds.set(700, `${HOME}/code/orbit`);
    const started = { "700": { folder: `${HOME}/code/orbit`, name: "web", at: startedAt(120), port: 3000 } };
    const t = trees({ ps, listening, cwds, started, home: HOME, self: 100, cores: 2, now: NOW }).find((r) => r.pid === 700);
    expect(t?.self).toBe(false);
    expect(t?.started?.name).toBe("web");
  });

  it("a server Lobby started is recognised after a restart", () => {
    const started = { "201": { folder: `${HOME}/code/orbit`, name: "web", at: startedAt(3 * 3_600), port: 5173 } };
    expect(run(started).find((r) => r.pid === 201)?.started?.name).toBe("web");
  });

  it("an agent directly above a listening process is never part of its tree", () => {
    const found = runWith({
      ps: ["  800   200  90000   0.0    10:00 claude", "  801   800  30000   0.0    05:00 node srv.js"],
      listen: [[801, ["127.0.0.1:3001"]]], cwds: [[801, `${HOME}/code/orbit`]],
    });
    expect(found.find((r) => r.ports.includes(3001))?.pid).toBe(801);
    expect(found.flatMap((r) => r.pids)).not.toContain(800);
  });

  it("a shell an agent runs a command with is passed through, and neither it nor the agent is part of the tree", () => {
    const found = runWith({
      ps: ["  810   200  90000   0.0    10:00 claude", "  811   810   1000   0.0    05:00 /bin/sh -c node srv.js",
        "  812   811  30000   0.0    05:00 node srv.js"],
      listen: [[812, ["127.0.0.1:3002"]]], cwds: [[812, `${HOME}/code/orbit`]],
    });
    expect(found.find((r) => r.ports.includes(3002))?.pid).toBe(812);
    expect(found.flatMap((r) => r.pids)).not.toContain(811);
    expect(found.flatMap((r) => r.pids)).not.toContain(810);
  });

  it("a package runner above a script's shell is the top, and the tree holds the runner, the shell and the listener", () => {
    const found = runWith({
      ps: ["  820     1   4000   0.0    20:00 -zsh", "  821   820  50000   0.0    10:00 npm run dev",
        "  822   821   1000   0.0    10:00 sh -c vite", `  823   822 300000   1.0    10:00 node ${HOME}/code/orbit/node_modules/.bin/vite`],
      listen: [[823, ["127.0.0.1:5174"]]], cwds: [[823, `${HOME}/code/orbit`]],
    });
    const vite = found.find((r) => r.ports.includes(5174));
    expect(vite?.pid).toBe(821);
    expect(vite?.pids.sort()).toEqual([821, 822, 823]);
    expect(vite?.command).toBe("npm run dev");
  });

  it("a note in started.json whose pid now belongs to another process is ignored", () => {
    // (the agent started five hours ago; the note is from a minute ago, for a process long gone)
    const found = runWith({
      ps: ["  830   200  90000   0.0    05:00:00 claude", "  831   830  30000   0.0    01:00 node srv.js"],
      listen: [[831, ["127.0.0.1:3003"]]], cwds: [[831, `${HOME}/code/orbit`]],
      started: { "830": { folder: `${HOME}/code/orbit`, name: "web", at: startedAt(60), port: 3003, by: "probe" } },
    });
    expect(found.find((r) => r.ports.includes(3003))?.pid).toBe(831);
    expect(found.map((r) => r.pid)).not.toContain(830);
    expect(found.flatMap((r) => r.pids)).not.toContain(830);
    expect(found.filter((r) => r.started !== undefined)).toEqual([]);
  });

  it("a process listening in the home folder whose program is an app is not listed", () => {
    const found = runWith({
      ps: ["  850     1  10000   0.0    01:00 /Applications/Editor.app/Contents/MacOS/Editor --serve",
        "  851     1  10000   0.0    01:00 /System/Library/CoreServices/helper",
        `  852     1  10000   0.0    01:00 ${HOME}/Applications/Tool.app/Contents/MacOS/Tool`],
      listen: [[850, ["127.0.0.1:3010"]], [851, ["127.0.0.1:3011"]], [852, ["127.0.0.1:3012"]]],
      cwds: [[850, `${HOME}/code/orbit`], [851, `${HOME}/code/orbit`], [852, `${HOME}/code/orbit`]],
    });
    expect(found.map((r) => r.pid)).not.toContain(850);
    expect(found.map((r) => r.pid)).not.toContain(851);
    expect(found.map((r) => r.pid)).not.toContain(852);
  });

  it("a process Lobby started that listens on nothing is listed with no ports, once", () => {
    const started = {
      "840": { folder: `${HOME}/code/orbit`, name: "watch", at: startedAt(120), port: null, by: "probe" },
      "841": { folder: `${HOME}/code/orbit`, name: "inner", at: startedAt(120), port: null, by: "probe" },
    };
    const found = runWith({
      ps: ["  840   100  20000   0.0    02:00 node watch.js", "  841   840  10000   0.0    02:00 node inner.js"],
      started,
    });
    const watch = found.filter((r) => r.pid === 840);
    expect(watch).toHaveLength(1);
    expect(watch[0]).toMatchObject({ ports: [], cwd: `${HOME}/code/orbit`, self: false, started: started["840"] });
    expect(watch[0].pids.sort()).toEqual([840, 841]);
    expect(found.map((r) => r.pid)).not.toContain(841);
  });
});
