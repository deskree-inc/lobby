import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { relayAddressProblem } from "./invitation";
import { DEFAULT_DISCOVERY, loadSessionSettings } from "./settings";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-session-settings-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const file = () => join(dir, "sessions.json");
const exists = async (path: string) => stat(path).then(() => true, () => false);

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
});
