import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assign, readLaunch } from "./launch";
import type { Running } from "./scan";
import { moved } from "./start";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "lobby-launch-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const write = async (json: unknown) => {
  await mkdir(join(dir, ".claude"), { recursive: true });
  await writeFile(join(dir, ".claude", "launch.json"), typeof json === "string" ? json : JSON.stringify(json));
};

const run = (o: Partial<Running>): Running => ({ pid: 1, pids: [1], ports: [], cwd: dir, command: "", rss: 0, cpu: 0, age: 0, self: false, ...o });

describe("launch.json", () => {
  it("a folder with no launch.json has no servers and no error", async () => {
    expect(await readLaunch(dir)).toEqual({ servers: [], error: null });
  });

  it("keeps named entries with a program, and only the fields Lobby uses", async () => {
    await write({ configurations: [
      { name: "web", runtimeExecutable: "pnpm", runtimeArgs: ["dev"], port: 5173, env: { MODE: "dev", "bad key": "x" }, extra: true },
      { name: "no program" },
      { runtimeExecutable: "node" },
      { name: "web", runtimeExecutable: "node" },
      { name: "up", runtimeExecutable: "node", cwd: "../elsewhere" },
    ] });
    const { servers, error } = await readLaunch(dir);
    expect(error).toBeNull();
    expect(servers.map((s) => s.name)).toEqual(["web", "up"]);
    expect(servers[0]).toEqual({ name: "web", runtimeExecutable: "pnpm", runtimeArgs: ["dev"], port: 5173, cwd: "", env: { MODE: "dev" } });
    expect(servers[1].cwd).toBe("");
  });

  it("a broken file says so in one line, without its contents", async () => {
    await write("{ not json");
    const { servers, error } = await readLaunch(dir);
    expect(servers).toEqual([]);
    expect(error).toBe("Its .claude/launch.json isn't valid JSON.");
  });

  it("matches a running tree by what Lobby started, then its command, then its port", () => {
    const servers = [
      { name: "web", runtimeExecutable: "pnpm", runtimeArgs: ["dev"], port: 5173, cwd: "", env: {} },
      { name: "api", runtimeExecutable: "node", runtimeArgs: ["server.js"], port: 8080, cwd: "", env: {} },
      { name: "docs", runtimeExecutable: "mkdocs", runtimeArgs: ["serve"], port: 8000, cwd: "", env: {} },
    ];
    const web = run({ pid: 10, ports: [5173], command: "node /bin/pnpm dev" });
    const api = run({ pid: 11, ports: [8080], command: "something else" });
    const docs = run({ pid: 12, ports: [9999], started: { folder: dir, name: "docs", at: 1, port: 9999 } });
    const m = assign([web, api, docs], dir, () => dir, servers);
    expect(m.get(servers[0])?.pid).toBe(10);
    expect(m.get(servers[1])?.pid).toBe(11);
    expect(m.get(servers[2])?.pid).toBe(12);
  });

  it("running on another port this once moves the entry's port in its arguments and environment", () => {
    const s = { name: "web", runtimeExecutable: "pnpm", runtimeArgs: ["dev", "--port", "8090", "--x=18090"], port: 8090, cwd: "", env: { URL: "http://localhost:8090" } };
    expect(moved(s, 8091)).toEqual({ args: ["dev", "--port", "8091", "--x=18090"], env: { URL: "http://localhost:8091", PORT: "8091" } });
    expect(moved(s, 8090)).toEqual({ args: s.runtimeArgs, env: s.env });
  });
});
