import { describe, expect, it } from "vitest";
import { parseLsof, parsePs, portsOf, seconds, trees } from "./scan";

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

const run = (started = {}) => trees({
  ps: parsePs(PS), listening: parseLsof(LISTEN),
  cwds: new Map([...parseLsof(CWDS)].map(([pid, names]) => [pid, names[0]])),
  started, home: HOME, self: 100, cores: 2,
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
    const started = { "700": { folder: `${HOME}/code/orbit`, name: "web", at: 1, port: 3000 } };
    const t = trees({ ps, listening, cwds, started, home: HOME, self: 100, cores: 2 }).find((r) => r.pid === 700);
    expect(t?.self).toBe(false);
    expect(t?.started?.name).toBe("web");
  });

  it("a server Lobby started is recognised after a restart", () => {
    const started = { "201": { folder: `${HOME}/code/orbit`, name: "web", at: 1, port: 5173 } };
    expect(run(started).find((r) => r.pid === 201)?.started?.name).toBe("web");
  });
});
