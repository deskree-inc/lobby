import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Grants } from "../microapps/grants";
import type { Microapp } from "../microapps/manifest";
import { relayAddressProblem } from "./invitation";
import type { openOnRelay } from "./relay-client";
import { createSessions } from "./service";
import { DEFAULT_DISCOVERY, loadSessionSettings, MAIN_RELAY, type SessionSettings, testSessionSettings } from "./settings";
import { boundedSocket } from "./socket";

// No test makes a socket: the real socket is replaced by a spy.
vi.mock("./socket", () => ({ boundedSocket: vi.fn(() => ({ send() {}, close() {}, on() {} })) }));

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-session-settings-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const file = () => join(dir, "sessions.json");
const exists = async (path: string) => stat(path).then(() => true, () => false);

// The session service over these settings, with one installed microapp allowed to open sessions and a stubbed relay
// that refuses, so open's call to it can be read without any socket.
function withSettings(settings: SessionSettings) {
  const app = { id: "probe", name: "Probe", version: "1.0.0", description: "", permissions: [], dir: "apps/probe" } as Microapp;
  const openOn = vi.fn<typeof openOnRelay>(async () => ({ ok: false, reason: "The relay could not be reached." }));
  const sessions = createSessions({
    registry: { list: () => [app], get: (id) => (id === "probe" ? app : undefined) },
    grants: { has: () => true, onChange: () => () => {} } as unknown as Grants,
    settings, host: { start: vi.fn(), stop: vi.fn() }, openOnRelay: openOn, digestOf: vi.fn(async () => "d".repeat(64)),
    removing: () => false, now: () => Date.now(), importLimits: { maxFiles: 2000, maxBytes: 50 * 1024 * 1024 },
  });
  return { sessions, openOn };
}

describe("session settings", () => {
  it("with nothing saved the discovery address is the default, and an emptied one stays empty", async () => {
    const settings = await loadSessionSettings(dir, { allowLoopback: false });
    expect(settings.discovery()).toBe(DEFAULT_DISCOVERY);
    expect(DEFAULT_DISCOVERY).toBe("stun:stun.l.google.com:19302");
    expect(settings.relay()).toBeUndefined();
    expect(settings.accessKey()).toBeUndefined();
    expect(settings.relayOnly()).toBe(false);
    expect(settings.name()).toBe("");
    expect((await loadSessionSettings(dir, { defaultDiscovery: "stun:discovery.example.com:3478", allowLoopback: false })).discovery())
      .toBe("stun:discovery.example.com:3478");

    expect(await settings.set({ discovery: "" })).toEqual({ ok: true });
    expect(settings.discovery()).toBeUndefined();
    const reloaded = await loadSessionSettings(dir, { defaultDiscovery: "stun:discovery.example.com:3478", allowLoopback: false });
    expect(reloaded.discovery()).toBeUndefined();
    expect(JSON.parse(await readFile(file(), "utf8"))).toEqual({ discovery: "" });
  });

  it("an address relayAddressProblem refuses is not saved", async () => {
    const settings = await loadSessionSettings(dir, { allowLoopback: false });
    for (const address of ["ws://relay.example.com", "wss://192.168.1.4", "wss://relay.local", "https://relay.example.com", "wss://a b"]) {
      const reason = relayAddressProblem(address, { allowLoopback: false });
      expect(reason).toBeTypeOf("string");
      expect(await settings.set({ relay: address, name: "Ada" })).toEqual({ ok: false, reason });
    }
    expect(settings.relay()).toBeUndefined();
    expect(settings.name()).toBe("");
    expect(await exists(file())).toBe(false);

    expect(await settings.set({ relay: "wss://relay.example.com/lobby", accessKey: "k1", relayOnly: true, name: "  Ada  " })).toEqual({ ok: true });
    expect(settings.relay()).toBe("wss://relay.example.com/lobby");
    expect(settings.accessKey()).toBe("k1");
    expect(settings.relayOnly()).toBe(true);
    expect(settings.name()).toBe("Ada");
    expect(await settings.set({ name: "x".repeat(33) })).toEqual({ ok: false, reason: "A name cannot be longer than 32 characters." });

    // A hand-edited file cannot name a relay Lobby would refuse.
    await writeFile(file(), JSON.stringify({ relay: "ws://relay.example.com" }));
    expect((await loadSessionSettings(dir, { allowLoopback: false })).relay()).toBeUndefined();

    const again = await loadSessionSettings(dir, { allowLoopback: false });
    expect(await again.set({ relay: "wss://relay.example.com" })).toEqual({ ok: true });
    expect(await again.set({ relay: "", accessKey: "" })).toEqual({ ok: true });
    expect(again.relay()).toBeUndefined();
    expect(again.accessKey()).toBeUndefined();
  });

  it("with nothing set, the relay is the main relay, and Lobby still opens no socket until a session is opened or joined", async () => {
    expect(MAIN_RELAY).toBe("wss://relay.lobby.deskree.com");
    const settings = await loadSessionSettings(dir, { defaultRelay: MAIN_RELAY, allowLoopback: false });
    expect(settings.relay()).toBe(MAIN_RELAY);
    expect(settings.accessKey()).toBeUndefined();
    expect(await exists(file())).toBe(false);

    // A relay the person saved wins, and clearing it brings the main relay back.
    expect(await settings.set({ relay: "wss://relay.example.com/lobby" })).toEqual({ ok: true });
    expect(settings.relay()).toBe("wss://relay.example.com/lobby");
    expect(await settings.set({ relay: "" })).toEqual({ ok: true });
    expect(settings.relay()).toBe(MAIN_RELAY);
    expect((await loadSessionSettings(dir, { defaultRelay: MAIN_RELAY, allowLoopback: false })).relay()).toBe(MAIN_RELAY);
    // A hand-edited address Lobby refuses gives no relay, not the main one.
    await writeFile(file(), JSON.stringify({ relay: "ws://relay.example.com" }));
    expect((await loadSessionSettings(dir, { defaultRelay: MAIN_RELAY, allowLoopback: false })).relay()).toBeUndefined();

    await rm(file());
    const fresh = await loadSessionSettings(dir, { defaultRelay: MAIN_RELAY, allowLoopback: false });
    expect(await exists(file())).toBe(false);
    const { sessions, openOn } = withSettings(fresh);
    expect(sessions.of("probe")).toBeUndefined();
    expect(sessions.inSession("probe")).toBe(false);
    sessions.onPage("probe", () => {});
    expect(sessions.invitation("0".repeat(32))).toBeUndefined();
    expect(openOn).not.toHaveBeenCalled();
    expect(boundedSocket).not.toHaveBeenCalled();
    expect(await exists(file())).toBe(false);

    // Opening a session is what reaches the main relay, with no access key, once the person accepted the host's address
    // notice.
    expect(await fresh.sawHostNotice()).toEqual({ ok: true });
    expect(await sessions.open("probe")).toEqual({ ok: false, reason: "The relay could not be reached." });
    expect(openOn).toHaveBeenCalledTimes(1);
    const [, place] = openOn.mock.calls[0];
    expect(place).toMatchObject({ relay: "wss://relay.lobby.deskree.com", as: "host" });
    expect(place).not.toHaveProperty("accessKey");
  });

  it("clearing the relay clears its access key, so it is never sent to the main relay", async () => {
    const settings = await loadSessionSettings(dir, { defaultRelay: MAIN_RELAY, allowLoopback: false });
    expect(await settings.set({ relay: "wss://relay.example.com/lobby", accessKey: "k1" })).toEqual({ ok: true });
    expect(settings.accessKey()).toBe("k1");

    expect(await settings.set({ relay: "" })).toEqual({ ok: true });
    expect(settings.accessKey()).toBeUndefined();
    expect(settings.relay()).toBe(MAIN_RELAY);
    expect(JSON.parse(await readFile(file(), "utf8"))).not.toHaveProperty("accessKey");
    const reloaded = await loadSessionSettings(dir, { defaultRelay: MAIN_RELAY, allowLoopback: false });
    expect(reloaded.accessKey()).toBeUndefined();
    expect(reloaded.relay()).toBe(MAIN_RELAY);

    // Clearing the relay while setting a new key is refused, and changes nothing.
    expect(await settings.set({ relay: "wss://relay.example.com/lobby", accessKey: "k1" })).toEqual({ ok: true });
    expect(await settings.set({ relay: "", accessKey: "k2" })).toEqual({ ok: false, reason: "Set your own relay first." });
    expect(JSON.parse(await readFile(file(), "utf8"))).toEqual({ relay: "wss://relay.example.com/lobby", accessKey: "k1" });
    expect(settings.accessKey()).toBe("k1");
  });

  it("a saved access key with no saved relay is never sent to the main relay", async () => {
    // A file written before keys went with their relay, or by hand.
    await writeFile(file(), JSON.stringify({ accessKey: "k1" }));
    const settings = await loadSessionSettings(dir, { defaultRelay: MAIN_RELAY, allowLoopback: false });
    expect(settings.relay()).toBe(MAIN_RELAY);
    expect(settings.ownRelay()).toBe(false);
    expect(settings.accessKey()).toBeUndefined();
    // A key cannot be saved while no relay of the person's own is, which is why the page disables Add… then.
    expect(await settings.set({ accessKey: "k2" })).toEqual({ ok: false, reason: "Set your own relay first." });
    expect(JSON.parse(await readFile(file(), "utf8"))).toEqual({ accessKey: "k1" });
    expect(settings.accessKey()).toBeUndefined();

    const { sessions, openOn } = withSettings(settings);
    expect(await settings.sawHostNotice()).toEqual({ ok: true });
    expect(await sessions.open("probe")).toEqual({ ok: false, reason: "The relay could not be reached." });
    expect(openOn).toHaveBeenCalledTimes(1);
    expect(openOn.mock.calls[0][1]).toMatchObject({ relay: MAIN_RELAY, as: "host" });
    expect(openOn.mock.calls[0][1]).not.toHaveProperty("accessKey");

    // A key is saved and given once the person saves a relay of their own, and not for a saved address Lobby refuses.
    expect(await settings.set({ relay: "wss://relay.example.com/lobby" })).toEqual({ ok: true });
    expect(settings.ownRelay()).toBe(true);
    expect(await settings.set({ accessKey: "k2" })).toEqual({ ok: true });
    expect(settings.accessKey()).toBe("k2");
    await writeFile(file(), JSON.stringify({ relay: "ws://relay.example.com", accessKey: "k1" }));
    const refused = await loadSessionSettings(dir, { defaultRelay: MAIN_RELAY, allowLoopback: false });
    expect(refused.relay()).toBeUndefined();
    expect(refused.ownRelay()).toBe(false);
    expect(refused.accessKey()).toBeUndefined();
    expect(await refused.set({ accessKey: "k3" })).toEqual({ ok: false, reason: "Set your own relay first." });
  });

  it("the file has mode 0600", async () => {
    const settings = await loadSessionSettings(dir, { allowLoopback: false });
    expect(await settings.set({ name: "Ada", discovery: "" })).toEqual({ ok: true });
    expect((await stat(file())).mode & 0o777).toBe(0o600);
    expect(await settings.set({ relayOnly: true })).toEqual({ ok: true });
    expect((await stat(file())).mode & 0o777).toBe(0o600);
  });

  it("a loopback relay is refused unless allowLoopback", async () => {
    const refusing = await loadSessionSettings(dir, { allowLoopback: false });
    const result = await refusing.set({ relay: "ws://127.0.0.1:4100" });
    expect(result).toEqual({ ok: false, reason: relayAddressProblem("ws://127.0.0.1:4100") });
    expect(refusing.relay()).toBeUndefined();

    const allowing = await loadSessionSettings(dir, { allowLoopback: true });
    expect(await allowing.set({ relay: "ws://127.0.0.1:4100" })).toEqual({ ok: true });
    expect(allowing.relay()).toBe("ws://127.0.0.1:4100");
    // The same file, read without the flag, gives no relay.
    expect((await loadSessionSettings(dir, { allowLoopback: false })).relay()).toBeUndefined();
  });

  it("a remembered yes is kept for that install only and survives a reload", async () => {
    const settings = await loadSessionSettings(dir, { allowLoopback: false });
    expect(settings.openAllowed("session-probe", "shipped:/a")).toBe(false);
    expect(await settings.allowOpen("session-probe", "shipped:/a")).toEqual({ ok: true });
    expect(settings.openAllowed("session-probe", "shipped:/a")).toBe(true);
    // Another install of it, an update for one, and another microapp are not allowed.
    expect(settings.openAllowed("session-probe", "imported:1:abc")).toBe(false);
    expect(settings.openAllowed("other", "shipped:/a")).toBe(false);
    expect(settings.openAllowed("constructor", "function Object() { [native code] }")).toBe(false);
    expect((await stat(file())).mode & 0o777).toBe(0o600);

    const reloaded = await loadSessionSettings(dir, { allowLoopback: false });
    expect(reloaded.openAllowed("session-probe", "shipped:/a")).toBe(true);
    expect(reloaded.openAllowed("session-probe", "shipped:/b")).toBe(false);

    // A malformed entry is left out; the others are read.
    await writeFile(file(), JSON.stringify({ name: "Ada", openAllowed: { "session-probe": 7, other: "imported:1:abc" } }));
    const handEdited = await loadSessionSettings(dir, { allowLoopback: false });
    expect(handEdited.openAllowed("session-probe", "7")).toBe(false);
    expect(handEdited.openAllowed("other", "imported:1:abc")).toBe(true);
    await writeFile(file(), JSON.stringify({ name: "Ada", openAllowed: ["session-probe"] }));
    expect((await loadSessionSettings(dir, { allowLoopback: false })).name()).toBe("Ada");
  });

  it("forgetOpen removes the yes and keeps every other setting", async () => {
    const settings = await loadSessionSettings(dir, { allowLoopback: true });
    expect(await settings.set({ relay: "ws://127.0.0.1:4100", accessKey: "k1", relayOnly: true, discovery: "", name: "Ada" })).toEqual({ ok: true });
    expect(await settings.allowOpen("session-probe", "shipped:/a")).toEqual({ ok: true });
    expect(await settings.allowOpen("other", "shipped:/b")).toEqual({ ok: true });

    await settings.forgetOpen("session-probe");
    expect(settings.openAllowed("session-probe", "shipped:/a")).toBe(false);
    expect(settings.openAllowed("other", "shipped:/b")).toBe(true);
    expect(JSON.parse(await readFile(file(), "utf8"))).toEqual({
      relay: "ws://127.0.0.1:4100", accessKey: "k1", relayOnly: true, discovery: "", name: "Ada", openAllowed: { other: "shipped:/b" },
    });
    expect((await stat(file())).mode & 0o777).toBe(0o600);
    // Forgetting one that is not there changes nothing.
    await settings.forgetOpen("never-allowed");
    const reloaded = await loadSessionSettings(dir, { allowLoopback: true });
    expect(reloaded.openAllowed("session-probe", "shipped:/a")).toBe(false);
    expect(reloaded.openAllowed("other", "shipped:/b")).toBe(true);
    expect(reloaded.relay()).toBe("ws://127.0.0.1:4100");
    expect(reloaded.name()).toBe("Ada");
  });

  it("set keeps the remembered yes", async () => {
    const settings = await loadSessionSettings(dir, { allowLoopback: false });
    expect(await settings.allowOpen("session-probe", "shipped:/a")).toEqual({ ok: true });
    expect(await settings.set({ name: "Ada", relayOnly: true })).toEqual({ ok: true });
    expect(settings.openAllowed("session-probe", "shipped:/a")).toBe(true);
    expect(JSON.parse(await readFile(file(), "utf8"))).toEqual({ name: "Ada", relayOnly: true, openAllowed: { "session-probe": "shipped:/a" } });
    expect((await loadSessionSettings(dir, { allowLoopback: false })).openAllowed("session-probe", "shipped:/a")).toBe(true);
  });

  it("the host's address notice is kept once seen, survives other changes, and set cannot write it", async () => {
    const settings = await loadSessionSettings(dir, { allowLoopback: false });
    expect(settings.hostNoticeSeen()).toBe(false);
    // The settings page's own patch cannot write it.
    expect(await settings.set({ hostNoticeSeen: true } as never)).toEqual({ ok: true });
    expect(settings.hostNoticeSeen()).toBe(false);
    expect(JSON.parse(await readFile(file(), "utf8"))).not.toHaveProperty("hostNoticeSeen");

    expect(await settings.sawHostNotice()).toEqual({ ok: true });
    expect(settings.hostNoticeSeen()).toBe(true);
    expect(JSON.parse(await readFile(file(), "utf8"))).toEqual({ hostNoticeSeen: true });
    expect((await stat(file())).mode & 0o777).toBe(0o600);
    expect((await loadSessionSettings(dir, { allowLoopback: false })).hostNoticeSeen()).toBe(true);

    // Every other change keeps it, turning relay-only on included.
    expect(await settings.set({ relayOnly: true })).toEqual({ ok: true });
    expect(await settings.set({ name: "Ada" })).toEqual({ ok: true });
    expect(await settings.allowOpen("session-probe", "shipped:/a")).toEqual({ ok: true });
    expect(settings.hostNoticeSeen()).toBe(true);
    expect(JSON.parse(await readFile(file(), "utf8"))).toEqual({ hostNoticeSeen: true, relayOnly: true, name: "Ada", openAllowed: { "session-probe": "shipped:/a" } });
    const reloaded = await loadSessionSettings(dir, { allowLoopback: false });
    expect(reloaded.hostNoticeSeen()).toBe(true);
    expect(await reloaded.set({ relayOnly: false })).toEqual({ ok: true });
    expect(reloaded.hostNoticeSeen()).toBe(true);

    // Only true counts in a hand-written file.
    for (const value of ["yes", 1, "true", false, null]) {
      await writeFile(file(), JSON.stringify({ name: "Ada", hostNoticeSeen: value }));
      const handEdited = await loadSessionSettings(dir, { allowLoopback: false });
      expect(handEdited.hostNoticeSeen()).toBe(false);
      expect(handEdited.name()).toBe("Ada");
    }
  });

  it("a packaged app never takes the test answer or the loopback flag, whatever the environment holds", () => {
    for (const answer of ["allow", "not-now", "yes", ""]) {
      expect(testSessionSettings(true, { LOBBY_TEST_SESSION_ANSWER: answer, LOBBY_TEST_SESSION_ASKED: "/tmp/asked", LOBBY_TEST_RELAY_LOOPBACK: "1" }))
        .toBeUndefined();
    }
    expect(testSessionSettings(true, { LOBBY_TEST_RELAY_LOOPBACK: "1" })).toBeUndefined();
    expect(testSessionSettings(true, {})).toBeUndefined();
  });

  it("an unpackaged app takes only allow or not-now", () => {
    expect(testSessionSettings(false, {})).toBeUndefined();
    for (const answer of ["", "Allow", "yes", "run-once", "dont-run", "not now"]) {
      expect(testSessionSettings(false, { LOBBY_TEST_SESSION_ANSWER: answer, LOBBY_TEST_SESSION_ASKED: "/tmp/asked" })).toBeUndefined();
    }
    expect(testSessionSettings(false, { LOBBY_TEST_SESSION_ANSWER: "allow" })).toEqual({ answer: "allow", allowLoopback: false });
    expect(testSessionSettings(false, { LOBBY_TEST_SESSION_ANSWER: "not-now", LOBBY_TEST_SESSION_ASKED: "/tmp/asked" }))
      .toEqual({ answer: "not-now", askedFile: "/tmp/asked", allowLoopback: false });
    // The loopback flag is "1" only, and stands on its own.
    expect(testSessionSettings(false, { LOBBY_TEST_RELAY_LOOPBACK: "1" })).toEqual({ allowLoopback: true });
    expect(testSessionSettings(false, { LOBBY_TEST_RELAY_LOOPBACK: "true" })).toBeUndefined();
    expect(testSessionSettings(false, { LOBBY_TEST_SESSION_ANSWER: "maybe", LOBBY_TEST_RELAY_LOOPBACK: "1" })).toEqual({ allowLoopback: true });
  });
});
