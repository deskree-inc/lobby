import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { JOIN_PAGE, LOBBY_LINK, readInvitation, relayAddressProblem, writeInvitation, type Invitation } from "./invitation";

const SESSION = "0123456789abcdef0123456789abcdef";
const DIGEST = "ab".repeat(32);
const COMMIT = "cd".repeat(20);
const KEY = Uint8Array.from({ length: 32 }, (_, i) => i * 7 + 3);
const PREFIX = JOIN_PAGE;                                   // what Lobby writes (ADR 0061)
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const encode = (value: unknown) => PREFIX + Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

const invitation = (over: Partial<Invitation> = {}): Invitation => ({
  relay: "wss://relay.example.com",
  session: SESSION,
  key: { bytes: KEY },
  microapp: { id: "dice", name: "Dice", digest: DIGEST, from: { git: "https://github.com/someone/dice", commit: COMMIT, subfolder: "apps/dice" } },
  ...over,
});

// The JSON written for an invitation, as plain values that a test can break one field at a time.
const raw = (over: Record<string, unknown> = {}, microapp: Record<string, unknown> = {}) => ({
  v: 1,
  relay: "wss://relay.example.com",
  session: SESSION,
  key: b64(KEY),
  microapp: { id: "dice", name: "Dice", digest: DIGEST, ...microapp },
  ...over,
});

const reasonOf = (text: unknown, opts?: { allowLoopback?: boolean }) => {
  const r = readInvitation(text as string, opts);
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error("accepted");
  expect(typeof r.reason).toBe("string");
  expect(r.reason.length).toBeGreaterThan(0);
  return r.reason;
};

describe("invitation", () => {
  it("an invitation written then read is the same", () => {
    const withSubfolder = invitation();
    const withoutSubfolder = invitation({ microapp: { id: "dice", name: "Dice", digest: DIGEST, from: { git: "https://github.com/someone/dice", commit: "ef".repeat(32) } } });
    const withoutFrom = invitation({ microapp: { id: "dice", name: "Dés à jouer 🎲", digest: DIGEST } });
    for (const i of [withSubfolder, withoutSubfolder, withoutFrom]) {
      const text = writeInvitation(i);
      expect(text.startsWith(PREFIX)).toBe(true);
      expect(text).not.toMatch(/\s/);
      const r = readInvitation(text);
      expect(r).toEqual({ ok: true, invitation: i });
      if (!r.ok) throw new Error("refused");
      const bytes = r.invitation.key.bytes;
      expect(bytes).toBeInstanceOf(Uint8Array);
      expect(Buffer.isBuffer(bytes)).toBe(false);
      expect(bytes.length).toBe(32);
      expect(bytes.buffer.byteLength).toBe(32);
      expect(Object.prototype.hasOwnProperty.call(r.invitation.microapp, "from")).toBe("from" in i.microapp);
      if (r.invitation.microapp.from) {
        expect(Object.prototype.hasOwnProperty.call(r.invitation.microapp.from, "subfolder")).toBe(i.microapp.from?.subfolder !== undefined);
      }
    }

    // The written form: the version first, then the fields in the order Invitation lists them; the key as 43 characters.
    const json = JSON.parse(Buffer.from(writeInvitation(withSubfolder).slice(PREFIX.length), "base64url").toString("utf8"));
    expect(Object.keys(json)).toEqual(["v", "relay", "session", "key", "microapp"]);
    expect(json.v).toBe(1);
    expect(json.key).toBe(b64(KEY));
    expect(json.key).toHaveLength(43);
    expect(writeInvitation(withSubfolder)).not.toContain("=");
  });

  it("Lobby writes the join page's https link, and reads it and the lobby:join# link the page hands over alike", () => {
    expect(JOIN_PAGE).toBe("https://deskree-inc.github.io/lobby-microapps/join/#");
    const i = invitation();
    const text = writeInvitation(i);
    expect(text.startsWith(JOIN_PAGE)).toBe(true);
    const payload = text.slice(JOIN_PAGE.length);
    expect(readInvitation(text)).toEqual({ ok: true, invitation: i });
    expect(readInvitation(LOBBY_LINK + payload)).toEqual({ ok: true, invitation: i });
    expect(readInvitation(`  ${LOBBY_LINK}${payload}\n`)).toEqual({ ok: true, invitation: i });

    // Only those two beginnings: another host, another path, the page without its # or another scheme is refused.
    for (const prefix of ["https://example.com/join/#", "https://deskree-inc.github.io/lobby-microapps/join#",
      "https://deskree-inc.github.io/lobby-microapps/join/?#", "http://deskree-inc.github.io/lobby-microapps/join/#",
      "https://deskree-inc.github.io.example.com/lobby-microapps/join/#", "HTTPS://DESKREE-INC.GITHUB.IO/lobby-microapps/join/#",
      "lobby://join#", "lobby:join/#"]) {
      expect(reasonOf(prefix + payload)).toBe("An invitation must be a link written by Lobby.");
    }
  });

  it("text that is not an invitation is refused with Lobby's own words", () => {
    const good = writeInvitation(invitation());
    const payload = good.slice(PREFIX.length);
    const missing = raw();
    delete (missing as Record<string, unknown>).session;
    const noVersion = raw();
    delete (noVersion as Record<string, unknown>).v;
    for (const bad of [
      "",
      "   ",
      payload,
      `lobby:open#${payload}`,
      PREFIX,
      `${good}=`,
      `${PREFIX}${payload.slice(0, 10)}*${payload.slice(10)}`,
      `${PREFIX}${payload.slice(0, -1)}`,
      PREFIX + Buffer.from([0xff, 0xfe, 0xfd]).toString("base64url"),
      PREFIX + Buffer.from("{not json", "utf8").toString("base64url"),
      encode([1, 2, 3]),
      encode("text"),
      encode(null),
      encode(raw({ extra: true })),
      encode(raw({}, { extra: true })),
      PREFIX + Buffer.from(JSON.stringify(raw()).replace("{", `{"__proto__":{},`), "utf8").toString("base64url"),
      PREFIX + Buffer.from(JSON.stringify(raw()).replace(`"id":`, `"__proto__":{},"id":`), "utf8").toString("base64url"),
      encode(missing),
      encode(raw({}, { name: undefined })),
      encode(raw({}, { name: "" })),
      encode(raw({}, { from: { git: "https://github.com/someone/dice", commit: COMMIT, extra: 1 } })),
      encode(noVersion),
      encode(raw({ v: 2 })),
      encode(raw({ v: "1" })),
    ]) reasonOf(bad);
    for (const notText of [undefined, null, 42, {}, [good]]) reasonOf(notText);
    expect(reasonOf(encode(noVersion))).toBe(reasonOf(encode(raw({ v: 2 }))));

    expect(readInvitation(`  \n${good}\t `)).toEqual({ ok: true, invitation: invitation() });
  });

  it("a ws:// relay is refused, and wss:// to a private or loopback address is refused", () => {
    const relays = (relay: string, opts?: { allowLoopback?: boolean }) => {
      const problem = relayAddressProblem(relay, opts);
      const read = readInvitation(writeInvitation(invitation({ relay })), opts);
      expect(read.ok).toBe(problem === undefined);
      if (!read.ok) expect(read.reason).toBe(problem);
      return problem;
    };
    expect(relays("ws://relay.example.com")).toBeTypeOf("string");
    expect(relays("ws://relay.example.com")).toBe(relays("ws://203.0.113.9:8080"));
    for (const host of ["127.0.0.1", "10.0.0.1", "192.168.1.1", "[::1]", "[::ffff:127.0.0.1]", "[fe80::1]", "2130706433", "localhost", "relay"]) {
      expect(relays(`wss://${host}`)).toBeTypeOf("string");
    }
    expect(relays("wss://relay.local")).toBeTypeOf("string");
    expect(relays("wss://user:pass" + "@" + "relay.example.com")).toBeTypeOf("string");
    expect(relays("wss://relay.example.com/?x=1")).toBeTypeOf("string");
    expect(relays("wss://relay.example.com/#x")).toBeTypeOf("string");
    expect(relays("wss://relay.example.com/a b")).toBeTypeOf("string");
    expect(relays("https://relay.example.com")).toBeTypeOf("string");
    expect(relayAddressProblem("not an address")).toBeTypeOf("string");
    expect(relayAddressProblem(42 as unknown as string)).toBeTypeOf("string");

    for (const ok of ["wss://relay.example.com", "wss://relay.example.com:8443/path", "wss://203.0.113.9", "wss://[2606:4700:4700::1111]:443/r"]) {
      expect(relays(ok)).toBeUndefined();
    }

    expect(relays("ws://127.0.0.1:45123")).toBeTypeOf("string");
    expect(relays("ws://127.0.0.1:45123", { allowLoopback: false })).toBeTypeOf("string");
    expect(relays("ws://127.0.0.1:45123", { allowLoopback: true })).toBeUndefined();
    expect(relays("ws://127.0.0.1:45123/relay", { allowLoopback: true })).toBeUndefined();
    for (const still of ["ws://localhost:45123", "ws://[::1]:45123", "ws://127.0.0.2:45123", "ws://10.0.0.1:45123", "wss://127.0.0.1:45123",
      "ws://relay.example.com", "ws://127.0.0.1:45123/?x=1"]) {
      expect(relays(still, { allowLoopback: true })).toBeTypeOf("string");
    }
  });

  it("a key of 31 bytes, a session id of 31 characters and a text of 5 KB are each refused", () => {
    for (const length of [0, 31, 33]) reasonOf(encode(raw({ key: b64(new Uint8Array(length).fill(9)) })));
    reasonOf(encode(raw({ key: `${b64(KEY).slice(0, 42)}B` })));      // 43 characters whose last one holds bits past the 32nd byte
    reasonOf(encode(raw({ key: `${b64(KEY)}=` })));
    reasonOf(encode(raw({ key: hex(KEY) })));
    reasonOf(encode(raw({ key: Array.from(KEY) })));
    for (const session of [SESSION.slice(0, 31), `${SESSION}0`, SESSION.toUpperCase(), 7]) reasonOf(encode(raw({ session })));
    reasonOf(encode(raw({}, { digest: DIGEST.toUpperCase() })));
    reasonOf(encode(raw({}, { id: "Dice" })));

    const long = encode(raw({}, { name: "x".repeat(5 * 1024) }));
    expect(long.length).toBeGreaterThan(5 * 1024);
    reasonOf(long);
    reasonOf(`${PREFIX}${"A".repeat(5 * 1024)}`);
    reasonOf(" ".repeat(5000) + writeInvitation(invitation()).slice(0, 10));
  });

  it("a microapp name of more than 100 characters is refused", () => {
    // Characters outside the 16-bit range, so the limit is shown to count code points rather than UTF-16 units.
    for (const name of ["x".repeat(100), "\u{1F3B2}".repeat(100)]) {
      const i = invitation({ microapp: { id: "dice", name, digest: DIGEST } });
      expect(readInvitation(writeInvitation(i))).toEqual({ ok: true, invitation: i });
    }
    const reasons = ["x".repeat(101), "\u{1F3B2}".repeat(101), "y".repeat(2000)].map((name) => reasonOf(encode(raw({}, { name }))));
    expect(new Set(reasons).size).toBe(1);
    expect(reasons[0]).not.toBe(reasonOf(encode(raw({}, { name: "" }))));
  });

  it("a git address checkGitUrl refuses is refused", () => {
    const from = (over: Record<string, unknown>) => encode(raw({}, { from: { git: "https://github.com/someone/dice", commit: COMMIT, ...over } }));
    for (const git of ["http://github.com/someone/dice", "https://192.168.1.10/someone/dice", "https://localhost/someone/dice",
      "https://github.com:8443/someone/dice", "https://github.com", 7]) reasonOf(from({ git }));
    for (const commit of [COMMIT.slice(1), COMMIT.toUpperCase(), "cd".repeat(21), ""]) reasonOf(from({ commit }));
    for (const subfolder of ["../x", "a/../b", "/abs", "a//b", "a\\b", "", ".", 3]) reasonOf(from({ subfolder }));
    expect(readInvitation(from({ subfolder: "a/b" })).ok).toBe(true);
  });

  it("no refusal holds any part of the text it was given", () => {
    const keyB64 = b64(KEY);
    const keyHex = hex(KEY);
    const M = (n: number) => `QXMARK${n}ZQ`;
    const marked = (over: Record<string, unknown> = {}, microapp: Record<string, unknown> = {}) => raw({
      relay: `wss://${M(1).toLowerCase()}.example.com/${M(2)}`,
      ...over,
    }, {
      id: `dice-${M(3).toLowerCase()}`,
      name: M(4),
      from: { git: `https://github.com/${M(5)}/dice`, commit: COMMIT, subfolder: M(6) },
      ...microapp,
    });
    // One invitation per refusal rule, every field carrying a marker.
    const broken: [string, string][] = [
      ["version", encode(marked({ v: M(7) }))],
      ["extra key", encode(marked({ [M(8)]: M(9) }))],
      ["relay scheme", encode(marked({ relay: `ws://${M(10).toLowerCase()}.example.com/` }))],
      ["relay host", encode(marked({ relay: `wss://${M(11).toLowerCase()}/` }))],
      ["relay query", encode(marked({ relay: `wss://relay.example.com/?${M(12)}` }))],
      ["relay user", encode(marked({ relay: `wss://${M(13)}` + "@" + "relay.example.com" }))],
      ["relay blank", encode(marked({ relay: `wss://relay.example.com/ ${M(14)}` }))],
      ["relay unparsable", encode(marked({ relay: `wss://${M(15)}:99999` }))],
      ["session", encode(marked({ session: M(16) }))],
      ["key short", encode(marked({ key: keyB64.slice(0, 40) }))],
      ["key hex", encode(marked({ key: keyHex }))],
      ["key not text", encode(marked({ key: { [M(17)]: keyB64 } }))],
      ["microapp id", encode(marked({}, { id: M(18) }))],
      ["microapp name", encode(marked({}, { name: M(19).repeat(20) }))],
      ["microapp digest", encode(marked({}, { digest: M(20) }))],
      ["git", encode(marked({}, { from: { git: `http://${M(21)}.example.com/x`, commit: COMMIT } }))],
      ["commit", encode(marked({}, { from: { git: "https://github.com/someone/dice", commit: M(22) } }))],
      ["subfolder", encode(marked({}, { from: { git: "https://github.com/someone/dice", commit: COMMIT, subfolder: `../${M(23)}` } }))],
      ["not base64url", `${PREFIX}${M(24)}*${keyB64}`],
      ["no prefix", `${M(25)}${keyB64}`],
      ["not json", PREFIX + Buffer.from(`${M(26)} ${keyB64}`, "utf8").toString("base64url")],
      ["too long", `${PREFIX}${M(27)}${keyB64}${"A".repeat(5000)}`],
    ];
    const markers = Array.from({ length: 27 }, (_, n) => M(n + 1));
    for (const [rule, text] of broken) {
      const reason = reasonOf(text);
      const payload = text.startsWith(PREFIX) ? text.slice(PREFIX.length) : text;
      for (const part of [...markers, ...markers.map((m) => m.toLowerCase()), keyB64, keyHex, payload, text]) {
        expect(part.length, rule).toBeGreaterThan(0);
        expect(reason.includes(part), `${rule}: ${reason}`).toBe(false);
      }
    }

    // The same rule broken with two different values gives the very same words.
    const pairs: [unknown, unknown][] = [
      [marked({ session: "A" }), marked({ session: M(30) })],
      [marked({ key: keyB64.slice(0, 40) }), marked({ key: keyHex })],
      [marked({ relay: "ws://one.example.com" }), marked({ relay: "ws://two.example.org/x" })],
      [marked({ relay: "wss://10.0.0.1" }), marked({ relay: "wss://192.168.4.4" })],
      [marked({}, { digest: "1" }), marked({}, { digest: M(31) })],
      [marked({}, { from: { git: "http://a.example.com/x", commit: COMMIT } }), marked({}, { from: { git: "http://b.example.org/y", commit: COMMIT } })],
    ];
    for (const [a, b] of pairs) expect(reasonOf(encode(a))).toBe(reasonOf(encode(b)));
  });

  it("readInvitation never throws, for any text", () => {
    const fields = ["v", "relay", "session", "key", "microapp"];
    const microappFields = ["id", "name", "digest", "from"];
    const replaced = fc.oneof(
      fc.tuple(fc.constantFrom(...fields), fc.jsonValue()).map(([k, v]) => encode({ ...raw(), [k]: v })),
      fc.tuple(fc.constantFrom(...microappFields), fc.jsonValue()).map(([k, v]) => encode(raw({}, { [k]: v }))),
    );
    const text = fc.oneof(
      fc.string(),
      fc.string({ unit: "binary" }),
      fc.string().map((s) => PREFIX + s),
      fc.jsonValue().map(encode),
      replaced,
    );
    fc.assert(fc.property(text, fc.string(), fc.boolean(), (t, address, allowLoopback) => {
      const r = readInvitation(t, { allowLoopback });
      if (r.ok) {
        expect(Object.keys(r)).toEqual(["ok", "invitation"]);
      } else {
        expect(Object.keys(r)).toEqual(["ok", "reason"]);
        expect(typeof r.reason).toBe("string");
      }
      const problem = relayAddressProblem(address, { allowLoopback });
      expect(problem === undefined || typeof problem === "string").toBe(true);
    }), { numRuns: 2000 });
  });
});
