import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openedDays, recordOpen } from "../opens";
import { startSessions, type SessionsService } from "../sessions";
import { createPrivacy, type FinderSeam } from "./privacy";
import { expectMode } from "../../../test/mode";

// Everything here is in temp folders: Lobby's folder, a stand-in Claude Code settings file and its backup, and an empty
// PATH so no claude is found. Finder is a fake that only records what it was asked.
const FIXTURES = fileURLToPath(new URL("../../../test/fixtures/claude-code/hooks/", import.meta.url));

let root: string;
let dir: string;
let settings: string;
let env: NodeJS.ProcessEnv;
let started: SessionsService[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-privacy-"));
  dir = join(root, "data");
  await mkdir(dir);
  await mkdir(join(root, "bin"));
  await mkdir(join(root, "claude"));
  settings = join(root, "claude", "settings.json");
  env = { PATH: join(root, "bin") };
  started = [];
});

afterEach(async () => {
  for (const service of started) await service.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
});

async function start(): Promise<SessionsService> {
  const service = await startSessions({ dir, claudeSettingsPath: settings, env, now: () => 1_000_000 });
  started.push(service);
  return service;
}

function fakeFinder(): FinderSeam & { revealed: string[]; opened: string[] } {
  const revealed: string[] = [];
  const opened: string[] = [];
  return { revealed, opened, reveal: (path) => void revealed.push(path), open: (folder) => void opened.push(folder) };
}

// A stand-in for the calls that never reach the sessions service.
const noSessions = () => ({ clear: vi.fn(async () => {}) }) as unknown as SessionsService;

// A plain node:http post of one hook fixture, so Host is 127.0.0.1:<port> and no Origin is sent.
async function post(name: string, sessionId: string): Promise<number> {
  const { ingestPort, ingestToken } = JSON.parse(await readFile(join(dir, "config.json"), "utf8"));
  const payload = { ...JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")), session_id: sessionId };
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1", port: ingestPort, agent: false, method: "POST",
      path: `/hooks/claude-code/${ingestToken}`, headers: { "content-type": "application/json" },
    }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end(JSON.stringify(payload));
  });
}

const SESSION = "00000000-0000-4000-8000-000000000001";

describe("the privacy actions", () => {
  it("clearSessions empties the store and the snapshot, and a later hook event adds its session again", async () => {
    const sessions = await start();
    expect(await post("PermissionRequest", SESSION)).toBe(200);
    expect((await sessions.state()).records.map((r) => r.key)).toEqual([`claude-code:${SESSION}`]);
    let calls = 0;
    sessions.onChange(() => calls++);
    const privacy = createPrivacy({ dir, sessions, backups: () => [], finder: fakeFinder(), today: () => "2026-12-01" });

    await privacy.clearSessions();
    expect((await sessions.state()).records).toEqual([]);
    expect(JSON.parse(await readFile(join(dir, "snapshot.json"), "utf8"))).toEqual([]);
    expectMode((await stat(join(dir, "snapshot.json"))), 0o600);
    expect(calls).toBe(1);
    // The harness's last-hook time stays, so its status does not drop back to silent.
    expect(sessions.store.lastHookEventAt("claude-code")).toBe(1_000_000);

    expect(await post("PermissionRequest", SESSION)).toBe(200);
    expect((await sessions.state()).records).toMatchObject([{ key: `claude-code:${SESSION}`, status: "waiting" }]);
  });

  it("clearOpens makes openedDays give 0", async () => {
    await writeFile(join(dir, "opens.log"), "2026-11-25\n2026-11-30\n2026-12-01\n", { mode: 0o644 });
    expect(await openedDays(dir, "2026-12-01")).toEqual({ last14: 3 });
    const privacy = createPrivacy({ dir, sessions: noSessions(), backups: () => [], finder: fakeFinder(), today: () => "2026-12-01" });

    await privacy.clearOpens();
    expect(await openedDays(dir, "2026-12-01")).toEqual({ last14: 0 });
    // A start later the same day still gives 0; the next day gives 1.
    await recordOpen(dir, "2026-12-01");
    expect(await openedDays(dir, "2026-12-01")).toEqual({ last14: 0 });
    await recordOpen(dir, "2026-12-02");
    expect(await openedDays(dir, "2026-12-02")).toEqual({ last14: 1 });
    expectMode((await stat(join(dir, "opens.log"))), 0o600);
  });

  it("backups lists only backup files that exist", async () => {
    const present = `${settings}.lobby-backup`;
    const missing = join(root, "elsewhere", "settings.json.lobby-backup");
    await writeFile(present, "{}\n");
    const privacy = createPrivacy({
      dir, sessions: noSessions(), backups: () => [missing, present], finder: fakeFinder(), today: () => "2026-12-01",
    });
    const saved = new Date("2026-12-03T10:00:00Z");
    await utimes(present, saved, saved);
    expect(privacy.backups()).toEqual([{ path: present, savedAt: saved.getTime() }]);
    // A folder by that name is not a backup file.
    await mkdir(missing, { recursive: true });
    expect(privacy.backups()).toEqual([{ path: present, savedAt: saved.getTime() }]);
  });

  it("showBackups reveals each backup and showFolder opens Lobby's folder, through the seam", async () => {
    const present = `${settings}.lobby-backup`;
    const missing = join(root, "elsewhere.lobby-backup");
    await writeFile(present, "{}\n");
    const finder = fakeFinder();
    const privacy = createPrivacy({
      dir, sessions: noSessions(), backups: () => [present, missing], finder, today: () => "2026-12-01",
    });
    privacy.showBackups();
    expect(finder.revealed).toEqual([present]);
    privacy.showFolder();
    expect(finder.opened).toEqual([dir]);

    const none = fakeFinder();
    createPrivacy({ dir, sessions: noSessions(), backups: () => [missing], finder: none, today: () => "2026-12-01" }).showBackups();
    expect(none.revealed).toEqual([]);
    expect(none.opened).toEqual([]);
  });

  it("no call deletes a backup or writes a harness settings file", async () => {
    const backup = `${settings}.lobby-backup`;
    await writeFile(settings, JSON.stringify({ model: "unrelated" }));
    await writeFile(backup, JSON.stringify({ model: "before" }));
    // Set in the past, so a write in this test could not keep the same time.
    const past = new Date("2026-01-01T00:00:00Z");
    await utimes(settings, past, past);
    await utimes(backup, past, past);
    const before = await Promise.all([settings, backup].map(async (file) =>
      ({ bytes: await readFile(file), mtimeMs: (await stat(file)).mtimeMs })));

    const sessions = await start();
    await post("PermissionRequest", SESSION);
    const finder = fakeFinder();
    const privacy = createPrivacy({ dir, sessions, backups: () => [backup], finder, today: () => "2026-12-01" });
    await privacy.clearSessions();
    await privacy.clearOpens();
    expect(privacy.backups()).toEqual([{ path: backup, savedAt: past.getTime() }]);
    privacy.showBackups();
    privacy.showFolder();
    expect(finder.revealed).toEqual([backup]);
    expect(finder.opened).toEqual([dir]);

    const after = await Promise.all([settings, backup].map(async (file) =>
      ({ bytes: await readFile(file), mtimeMs: (await stat(file)).mtimeMs })));
    expect(after).toEqual(before);
  });
});
