import { randomBytes } from "node:crypto";
import type { IpcMainInvokeEvent, WebFrameMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callerCheck } from "../host/callers";
import type { Grants } from "../microapps/grants";
import type { Importer, Staged } from "../microapps/importer";
import type { Microapp } from "../microapps/manifest";
import type { MicroappRegistry } from "../microapps/registry";
import { directWords } from "../microapps/words";
import { readInvitation, writeInvitation, type Invitation } from "../sessions/invitation";
import type { openOnRelay, RelayLink, Socket } from "../sessions/relay-client";
import { boundedSocketWith } from "../sessions/socket";
import { newSessionKey } from "../sessions/seal";
import { createSessions, type Sessions } from "../sessions/service";
import type { SessionSettings } from "../sessions/settings";
import type { JoinStep } from "../sessions/transfer";

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
const handlers = new Map<string, Handler>();

vi.mock("electron", () => ({
  ipcMain: {
    handle: vi.fn((channel: string, fn: Handler) => {
      if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
      handlers.set(channel, fn);
    }),
    removeHandler: vi.fn((channel: string) => {
      handlers.delete(channel);
    }),
    on: vi.fn(),
  },
}));

const { endSessionsOnRemove, registerBoardSessionChannels, registerSessionChannels } = await import("./sessions");

const REFUSED = "This call is not allowed from this page.";
const NOT_INVITATION = "An invitation must start with lobby:join# and hold an invitation written by Lobby.";
const RELAY = "wss://relay.example.com:8443/lobby";
const DIGEST = "d".repeat(64);
const ACCESS_KEY = "made-up-access-key-0123456789";

// Each channel with arguments of the right types, as Lobby's own page would send them.
const SETTINGS_CALLS: Record<string, unknown[]> = {
  "settings:sessions-settings": [],
  "settings:sessions-set-settings": [{ name: "Ada" }],
  "settings:sessions-read-invitation": ["lobby:join#made-up"],
  "settings:sessions-pending-invitation": [],
  "settings:sessions-join": ["lobby:join#made-up", "Ada"],
  "settings:sessions-list": [],
  "settings:sessions-copy-invitation": ["notes"],
  "settings:sessions-remove": ["notes", 1],
  "settings:sessions-leave": ["notes"],
  "settings:sessions-check-relay": [],
  "settings:sessions-join-pending": ["Ada", "made-up-token"],
};
const BOARD_CALLS: Record<string, unknown[]> = {
  "board:session": ["notes"],
  "board:session-copy-invitation": ["notes"],
  "board:session-remove": ["notes", 1],
  "board:session-leave": ["notes"],
};

// Stand-in frames, told apart by their place and token only.
const boardFrame = { frameTreeNodeId: 1, frameToken: "board" } as unknown as WebFrameMain;
const widgetFrame = { frameTreeNodeId: 2, frameToken: "widget" } as unknown as WebFrameMain;
const hostPageFrame = { frameTreeNodeId: 3, frameToken: "host-page" } as unknown as WebFrameMain;
const transportFrame = { frameTreeNodeId: 4, frameToken: "transport" } as unknown as WebFrameMain;
const settingsFrame = { frameTreeNodeId: 5, frameToken: "settings" } as unknown as WebFrameMain;

// An invitation as a host's Lobby writes it, with the parts a page must never see.
function invitation(id = "notes", relay = RELAY) {
  const key = newSessionKey();
  const session = randomBytes(16).toString("hex");
  const text = writeInvitation({ relay, session, key, microapp: { id, name: "Notes <b>from the host</b>", digest: DIGEST } });
  return { text, session, keyText: Buffer.from(key.bytes).toString("base64url") };
}

function standIns() {
  const sessions = {
    of: vi.fn((_microapp: string): ReturnType<Sessions["of"]> => undefined),
    invitation: vi.fn((_session: string): string | undefined => undefined),
    join: vi.fn(async () => ({ ok: true, session: "0".repeat(32) }) as const),
    remove: vi.fn(),
    leave: vi.fn(async () => {}),
  };
  const settings = {
    relay: vi.fn((): string | undefined => RELAY), accessKey: vi.fn((): string | undefined => undefined), relayOnly: vi.fn(() => false),
    ownRelay: vi.fn(() => true),
    discovery: vi.fn(() => "stun:stun.example.com:3478"), name: vi.fn(() => "Ada"), set: vi.fn(async () => ({ ok: true }) as const),
  };
  const prepare = vi.fn(async (_invitation: Invitation): Promise<JoinStep> => ({ step: "ready" }));
  const digestOf = vi.fn(async (_id: string) => DIGEST);
  const installed = vi.fn(() => ["notes"]);
  const clipboard = { writeText: vi.fn() };
  const pending = vi.fn((): string | undefined => undefined);
  const clearPending = vi.fn();
  const connect = vi.fn((_url: string): Socket => ({ send: vi.fn(), close: vi.fn(), on: vi.fn() }));
  return { sessions, settings, prepare, digestOf, installed, clipboard, pending, clearPending, connect };
}

function make() {
  const s = standIns();
  const check = callerCheck({
    isBoard: (f) => f === boardFrame,
    microappOf: (f) => (f === widgetFrame || f === hostPageFrame ? "notes" : undefined),
    isSettings: (f) => f === settingsFrame,
    isTasks: () => false,
    isTransport: (f) => f === transportFrame,
  });
  const deps = {
    check, sessions: s.sessions as unknown as Sessions, settings: s.settings as unknown as SessionSettings, prepare: s.prepare,
    digestOf: s.digestOf, installed: s.installed, clipboard: s.clipboard, allowLoopback: false, pending: s.pending, clearPending: s.clearPending,
    connect: s.connect,
  };
  const settingsNames = registerSessionChannels(deps);
  const boardNames = registerBoardSessionChannels(deps);
  const asked = () => [...Object.values(s.sessions), ...Object.values(s.settings), s.prepare, s.digestOf, s.installed, s.clipboard.writeText, s.pending,
    s.clearPending, s.connect]
    .filter((fn) => fn.mock.calls.length > 0);
  return { settingsNames, boardNames, asked, ...s };
}

const call = (channel: string, senderFrame: unknown, ...args: unknown[]) =>
  Promise.resolve().then(() => handlers.get(channel)!({ senderFrame } as IpcMainInvokeEvent, ...args));

// A relay link that keeps every frame it is given and is over once it leaves.
function scriptedLink(you: number) {
  const link = {
    you,
    limits: { maxMessageBytes: 65_536, bytesPerSecond: 1_048_576 },
    over: false,
    listening: false,
    send: () => (link.over ? { ok: false as const, reason: "The session has ended." } : { ok: true as const }),
    drop: vi.fn(),
    leave: vi.fn(() => {
      link.over = true;
    }),
    on: () => {
      link.listening = true;
    },
  };
  return link;
}

// Turns of the event loop until the condition holds: bounded by turns, never by the clock.
async function until(condition: () => boolean): Promise<void> {
  for (let turn = 0; !condition(); turn++) {
    if (turn > 100_000) throw new Error("the condition never held");
    await new Promise((resolve) => setImmediate(resolve));
  }
}

beforeEach(() => {
  handlers.clear();
});

describe("session channels", () => {
  it("every session channel is refused from a microapp's page, a host page and the wrong one of board and settings", async () => {
    const { settingsNames, boardNames, asked } = make();
    expect([...settingsNames].sort()).toEqual(Object.keys(SETTINGS_CALLS).sort());
    expect([...boardNames].sort()).toEqual(Object.keys(BOARD_CALLS).sort());
    expect([...handlers.keys()].sort()).toEqual([...Object.keys(SETTINGS_CALLS), ...Object.keys(BOARD_CALLS)].sort());

    for (const [channel, args] of Object.entries(SETTINGS_CALLS)) {
      for (const frame of [widgetFrame, hostPageFrame, transportFrame, boardFrame, null]) {
        await expect(call(channel, frame, ...args), channel).rejects.toThrow(REFUSED);
      }
    }
    for (const [channel, args] of Object.entries(BOARD_CALLS)) {
      for (const frame of [widgetFrame, hostPageFrame, transportFrame, settingsFrame, null]) {
        await expect(call(channel, frame, ...args), channel).rejects.toThrow(REFUSED);
      }
    }
    expect(asked()).toEqual([]);
  });

  it("settings() never returns the access key", async () => {
    const { settings } = make();
    settings.accessKey.mockReturnValue(ACCESS_KEY);
    const answer = await call("settings:sessions-settings", settingsFrame);
    expect(answer).toEqual({ relay: RELAY, ownRelay: true, accessKeySet: true, relayOnly: false, discovery: "stun:stun.example.com:3478", name: "Ada" });
    expect(JSON.stringify(answer)).not.toContain(ACCESS_KEY);

    // The patch goes to the settings as given, and their refusal comes back as a value.
    settings.set.mockResolvedValueOnce({ ok: false, reason: "The session settings could not be saved." } as never);
    await expect(call("settings:sessions-set-settings", settingsFrame, { accessKey: ACCESS_KEY, relayOnly: true }))
      .resolves.toEqual({ ok: false, reason: "The session settings could not be saved." });
    expect(settings.set).toHaveBeenCalledWith({ accessKey: ACCESS_KEY, relayOnly: true });
    // A key the settings do not have, or a value of the wrong type, asks nothing.
    for (const patch of [{ other: "x" }, { relayOnly: "yes" }, { name: 5 }, ["relay"], null, "relay"]) {
      await expect(call("settings:sessions-set-settings", settingsFrame, patch)).rejects.toThrow("That call was not given what it needs.");
    }
    expect(settings.set).toHaveBeenCalledTimes(1);
  });

  it("readInvitation never returns the key", async () => {
    const { digestOf, installed } = make();
    const { text, session, keyText } = invitation();
    const answer = await call("settings:sessions-read-invitation", settingsFrame, text);
    expect(answer).toEqual({ ok: true, microapp: { id: "notes", name: "Notes <b>from the host</b>" }, relayHost: "relay.example.com:8443", have: true });
    const json = JSON.stringify(answer);
    for (const secret of [keyText, text, session, RELAY]) expect(json).not.toContain(secret);
    expect(digestOf).toHaveBeenCalledWith("notes");

    // Another version, a digest that cannot be read, or a microapp the person lacks: not had.
    digestOf.mockResolvedValueOnce("e".repeat(64));
    await expect(call("settings:sessions-read-invitation", settingsFrame, text)).resolves.toMatchObject({ ok: true, have: false });
    digestOf.mockRejectedValueOnce(new Error("ENOENT: /made-up/path"));
    await expect(call("settings:sessions-read-invitation", settingsFrame, text)).resolves.toMatchObject({ ok: true, have: false });
    installed.mockReturnValueOnce([]);
    await expect(call("settings:sessions-read-invitation", settingsFrame, text)).resolves.toMatchObject({ ok: true, have: false });

    // A refusal is the reader's fixed words.
    await expect(call("settings:sessions-read-invitation", settingsFrame, `${text}x`)).resolves.toEqual({ ok: false, reason: expect.any(String) });
    const refused = await call("settings:sessions-read-invitation", settingsFrame, `${text}x`) as { reason: string };
    expect(refused.reason).not.toContain(text);
  });

  it("copyInvitation puts the text on the clipboard and returns nothing to the page", async () => {
    const { sessions, clipboard } = make();
    const { text } = invitation();
    const live = { session: "1".repeat(32), you: 0, state: "live" as const, people: [{ participant: 0, name: "Ada" }], path: "relay" as const };
    sessions.of.mockReturnValue({ ...live, role: "host" });
    sessions.invitation.mockReturnValue(text);

    await expect(call("settings:sessions-copy-invitation", settingsFrame, "notes")).resolves.toBeUndefined();
    await expect(call("board:session-copy-invitation", boardFrame, "notes")).resolves.toBeUndefined();
    expect(clipboard.writeText.mock.calls).toEqual([[text], [text]]);
    expect(sessions.invitation).toHaveBeenCalledWith(live.session);
    clipboard.writeText.mockClear();

    // A guest's Lobby has no invitation to give, and with no session there is none either.
    sessions.of.mockReturnValue({ ...live, role: "guest", you: 1 });
    sessions.invitation.mockReturnValue(undefined);
    for (const [channel, frame] of [["settings:sessions-copy-invitation", settingsFrame], ["board:session-copy-invitation", boardFrame]] as const) {
      await expect(call(channel, frame, "notes")).rejects.toThrow("Only the session's host can copy its invitation.");
    }
    sessions.of.mockReturnValue(undefined);
    for (const [channel, frame] of [["settings:sessions-copy-invitation", settingsFrame], ["board:session-copy-invitation", boardFrame]] as const) {
      const error = await call(channel, frame, "notes").catch((e: Error) => e);
      expect((error as Error).message).toBe("That microapp is not in a session.");
      expect((error as Error).message).not.toContain(text);
    }
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });

  it("checkRelay with no relay set says so and connects nothing", async () => {
    const { settings, connect } = make();
    settings.relay.mockReturnValue(undefined);
    const answer = await call("settings:sessions-check-relay", settingsFrame) as { reachable: boolean; reason: string; at: string };
    expect(answer).toEqual({ reachable: false, reason: "Set a relay in settings first.", at: expect.any(String) });
    expect(Number.isNaN(Date.parse(answer.at))).toBe(false);
    expect(connect).not.toHaveBeenCalled();
  });

  it("join with text that is not an invitation gives Lobby's own words", async () => {
    const { sessions, prepare } = make();
    const answer = await call("settings:sessions-join", settingsFrame, "not an invitation", "Ada") as { ok: false; reason: string };
    expect(answer).toEqual({ ok: false, reason: NOT_INVITATION });
    expect(answer.reason).not.toContain("not an invitation");
    expect(prepare).not.toHaveBeenCalled();
    expect(sessions.join).not.toHaveBeenCalled();
  });

  it("join for a microapp the person lacks gives a review and joins nothing", async () => {
    const { sessions, prepare } = make();
    const { text, session } = invitation();
    const staged = { token: "t", id: "notes", name: "Notes", version: "1.0.0", description: "", source: { kind: "session", digest: DIGEST },
      heading: "", asks: [], findings: [] } as unknown as Staged;
    prepare.mockResolvedValueOnce({ step: "review", staged });
    await expect(call("settings:sessions-join", settingsFrame, text, "Ada")).resolves.toEqual({ review: staged });
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ session, relay: RELAY }));
    expect(sessions.join).not.toHaveBeenCalled();

    // Once it is installed at the host's version, the same invitation joins, and the session's id stays in the main process.
    const answer = await call("settings:sessions-join", settingsFrame, text, "Ada");
    expect(answer).toEqual({ ok: true });
    expect(sessions.join).toHaveBeenCalledWith(expect.objectContaining({ session }), "Ada", { sawAddressNotice: false });
  });

  it("join passes the address notice on only when the page says exactly that it was seen", async () => {
    const { sessions } = make();
    const { text } = invitation();
    await call("settings:sessions-join", settingsFrame, text, "Ada", { sawAddressNotice: true });
    for (const opts of [undefined, null, true, { sawAddressNotice: false }, { sawAddressNotice: "yes" }, { sawAddressNotice: 1 },
      { sawAddressNotice: true, more: 1 }, { other: true }, [true], Object.create({ sawAddressNotice: true })]) {
      await call("settings:sessions-join", settingsFrame, text, "Ada", opts);
    }
    expect(sessions.join.mock.calls.map((c) => (c as unknown[])[2])).toEqual([
      { sawAddressNotice: true }, ...Array.from({ length: 10 }, () => ({ sawAddressNotice: false })),
    ]);
  });

  it("join without the address notice gives directWords and contacts no relay", async () => {
    const apps = [{ id: "notes", name: "notes", version: "1.0.0", description: "", permissions: [], dir: "apps/notes" } as Microapp];
    const registry: MicroappRegistry = { list: () => [...apps], get: (id) => apps.find((m) => m.id === id) };
    const grants = { has: (_id: string, p: string) => p === "shared-sessions", onChange: () => () => {} } as unknown as Grants;
    const s = standIns();
    const settings = s.settings as unknown as SessionSettings;
    const scripted = vi.fn<typeof openOnRelay>(async () => ({ ok: false, reason: "The relay could not be reached." }));
    const digestOf = vi.fn(async () => DIGEST);
    const sessions = createSessions({
      registry, grants, settings, host: { start: vi.fn(), stop: vi.fn() }, openOnRelay: scripted, digestOf, removing: () => false,
      now: () => Date.now(), importLimits: { maxFiles: 10, maxBytes: 1_000 },
    });
    const check = callerCheck({
      isBoard: () => false, microappOf: () => undefined, isSettings: (f) => f === settingsFrame, isTasks: () => false, isTransport: () => false,
    });
    registerSessionChannels({ ...s, check, sessions, settings, allowLoopback: false });
    const { text } = invitation();
    await expect(call("settings:sessions-join", settingsFrame, text, "Ada")).resolves.toEqual({ ok: false, reason: directWords() });
    await expect(call("settings:sessions-join", settingsFrame, text, "Ada", { sawAddressNotice: false })).resolves.toEqual({ ok: false, reason: directWords() });
    expect(scripted).not.toHaveBeenCalled();
    expect(digestOf).not.toHaveBeenCalled();
    // Seen, the join goes on to the relay.
    await expect(call("settings:sessions-join", settingsFrame, text, "Ada", { sawAddressNotice: true })).resolves.toEqual({ ok: false, reason: "The relay could not be reached." });
    expect(scripted).toHaveBeenCalledTimes(1);
  });

  it("joinPending joins the pending invitation, returns no text and clears it once joined", async () => {
    const { sessions, prepare, pending, clearPending } = make();
    const { text, session, keyText } = invitation();
    pending.mockReturnValue(text);
    // The summary the page shows, with the token that names this link and nothing of it.
    const shown = await call("settings:sessions-pending-invitation", settingsFrame) as { token: string };
    expect(shown).toEqual({ ok: true, microapp: { id: "notes", name: "Notes <b>from the host</b>" }, relayHost: "relay.example.com:8443", have: true,
      token: expect.stringMatching(/^[0-9a-f]{32}$/) });
    for (const secret of [keyText, text, session, RELAY]) expect(JSON.stringify(shown)).not.toContain(secret);
    const { token } = shown;

    // A microapp the person lacks: the review, nothing joined, and the invitation still pending.
    const staged = { token: "t", id: "notes", name: "Notes", version: "1.0.0", description: "", source: { kind: "session", digest: DIGEST },
      heading: "", asks: [], findings: [] } as unknown as Staged;
    prepare.mockResolvedValueOnce({ step: "review", staged });
    await expect(call("settings:sessions-join-pending", settingsFrame, "Ada", token)).resolves.toEqual({ review: staged });
    expect(sessions.join).not.toHaveBeenCalled();
    expect(clearPending).not.toHaveBeenCalled();

    // A refusal from the service leaves it pending too.
    sessions.join.mockResolvedValueOnce({ ok: false, reason: "Someone in this session already uses that name." } as never);
    await expect(call("settings:sessions-join-pending", settingsFrame, "Ada", token, { sawAddressNotice: true }))
      .resolves.toEqual({ ok: false, reason: "Someone in this session already uses that name." });
    expect(clearPending).not.toHaveBeenCalled();

    // Joined: the same invitation, the name as given, the notice by the same rule as join, and then it is cleared.
    const answer = await call("settings:sessions-join-pending", settingsFrame, "Ada", token, { sawAddressNotice: true });
    expect(answer).toEqual({ ok: true });
    expect(prepare).toHaveBeenLastCalledWith(expect.objectContaining({ session, relay: RELAY }));
    expect(sessions.join).toHaveBeenLastCalledWith(expect.objectContaining({ session }), "Ada", { sawAddressNotice: true });
    expect(clearPending).toHaveBeenCalledTimes(1);
    for (const secret of [keyText, text, session, RELAY]) expect(JSON.stringify(answer)).not.toContain(secret);

    // A link that comes while a join is under way stays pending once that join is done.
    const later = invitation("other");
    sessions.join.mockImplementationOnce(async () => {
      pending.mockReturnValue(later.text);
      return { ok: true, session: "0".repeat(32) } as const;
    });
    await expect(call("settings:sessions-join-pending", settingsFrame, "Ada", token)).resolves.toEqual({ ok: true });
    expect(clearPending).toHaveBeenCalledTimes(1);
    pending.mockReturnValue(text);

    // A name or a token that is not text asks nothing.
    prepare.mockClear();
    pending.mockClear();
    for (const [name, t] of [[undefined, token], [5, token], [null, token], [["Ada"], token], ["Ada", undefined], ["Ada", 5], ["Ada", null]]) {
      await expect(call("settings:sessions-join-pending", settingsFrame, name, t)).rejects.toThrow("That call was not given what it needs.");
    }
    expect(pending).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });

  it("joinPending with nothing pending gives Lobby's own words and asks no service", async () => {
    const { sessions, prepare, pending, clearPending, digestOf } = make();
    await expect(call("settings:sessions-join-pending", settingsFrame, "Ada", "made-up-token"))
      .resolves.toEqual({ ok: false, reason: "No invitation from a link is waiting. Paste one instead." });
    expect(pending).toHaveBeenCalledTimes(1);
    for (const fn of [prepare, sessions.join, clearPending, digestOf]) expect(fn).not.toHaveBeenCalled();
  });

  it("joinPending joins nothing when another link replaced the one shown, and gives what the new one says", async () => {
    const { sessions, prepare, pending, clearPending } = make();
    const first = invitation();
    pending.mockReturnValue(first.text);
    const shown = await call("settings:sessions-pending-invitation", settingsFrame) as { token: string };

    // A second link arrives between the summary being drawn and Join: the first one's token joins nothing.
    const second = invitation("other");
    pending.mockReturnValue(second.text);
    const answer = await call("settings:sessions-join-pending", settingsFrame, "Ada", shown.token) as { pending: { token: string } };
    expect(answer).toEqual({
      ok: false, reason: "Another invitation came from a link. Check what it says now, then press Join again.",
      pending: { ok: true, microapp: { id: "other", name: "Notes <b>from the host</b>" }, relayHost: "relay.example.com:8443", have: false,
        token: expect.stringMatching(/^[0-9a-f]{32}$/) },
    });
    expect(answer.pending.token).not.toBe(shown.token);
    for (const secret of [second.keyText, second.text, second.session, RELAY]) expect(JSON.stringify(answer)).not.toContain(secret);
    for (const fn of [prepare, sessions.join, clearPending]) expect(fn).not.toHaveBeenCalled();

    // The token the new summary gave joins the new one; the old token stays refused.
    await expect(call("settings:sessions-join-pending", settingsFrame, "Ada", shown.token)).resolves.toMatchObject({ ok: false });
    expect(prepare).not.toHaveBeenCalled();
    await expect(call("settings:sessions-join-pending", settingsFrame, "Ada", answer.pending.token)).resolves.toEqual({ ok: true });
    expect(sessions.join).toHaveBeenCalledWith(expect.objectContaining({ session: second.session }), "Ada", { sawAddressNotice: false });
    expect(clearPending).toHaveBeenCalledTimes(1);
  });

  it("the relay host shown is the host Lobby connects to, also with a backslash in a wss address", async () => {
    make();
    // A real backslash: a wss address's host ends there, so the part after it is the path.
    const relay = "wss://good.example\\@evil.example/lobby";
    const { text } = invitation("notes", relay);
    const answer = await call("settings:sessions-read-invitation", settingsFrame, text) as { ok: boolean; relayHost: string };
    expect(answer).toMatchObject({ ok: true, relayHost: "good.example" });

    // The socket a session uses looks up and dials that same host, for the same address.
    const lookups: string[] = [];
    const dialled: { host: string; port: number; servername?: string }[] = [];
    const socket = boundedSocketWith(relay, { maxText: 1_024, maxBinary: () => 1_024, allowLoopback: false }, {
      lookup: async (host) => (lookups.push(host), ["8.8.8.8"]),
      tlsConnect: (o) => {
        dialled.push(o);
        throw new Error("no connection in a unit test");
      },
    });
    await until(() => dialled.length > 0);
    socket.close();
    expect(lookups).toEqual(["good.example"]);
    expect(dialled).toEqual([{ host: "8.8.8.8", port: 443, servername: "good.example" }]);
    for (const seen of [answer.relayHost, ...lookups, ...dialled.map((d) => d.servername)]) expect(seen).not.toContain("evil.example");
  });

  it("removing a microapp ends its session first", async () => {
    // An importer that runs its listeners one after another, in the order they were registered, as importer.ts does.
    const listeners: ((id: string) => Promise<void>)[] = [];
    const importer: Pick<Importer, "onRemove"> = {
      onRemove(cb) {
        listeners.push(cb);
        return () => {
          listeners.splice(listeners.indexOf(cb), 1);
        };
      },
    };
    const order: string[] = [];
    const sessions = {
      leave: vi.fn(async (id: string) => {
        await Promise.resolve();
        order.push(`leave ${id}`);
      }),
    };
    endSessionsOnRemove(importer, sessions);
    importer.onRemove(async (id) => {
      order.push(`forget ${id}`);
    });
    for (const cb of [...listeners]) await cb("notes");
    expect(order).toEqual(["leave notes", "forget notes"]);
    expect(sessions.leave).toHaveBeenCalledWith("notes");
  });

  it("quitting leaves no relay link open", async () => {
    const apps = ["notes", "other"].map((id) => ({ id, name: id, version: "1.0.0", description: "", permissions: [], dir: `apps/${id}` }) as Microapp);
    const registry: MicroappRegistry = { list: () => [...apps], get: (id) => apps.find((m) => m.id === id) };
    const grants = { has: (_id: string, p: string) => p === "shared-sessions", onChange: () => () => {} } as unknown as Grants;
    const settings = {
      relay: () => RELAY, accessKey: () => undefined, relayOnly: () => false, discovery: () => undefined, ownRelay: () => true, name: () => "Ada",
      set: async () => ({ ok: true }), openAllowed: () => true, allowOpen: async () => ({ ok: true }), forgetOpen: async () => undefined,
      hostNoticeSeen: () => true, sawHostNotice: async () => ({ ok: true }),
    } as SessionSettings;
    const links: ReturnType<typeof scriptedLink>[] = [];
    const scripted = vi.fn<typeof openOnRelay>(async (_deps, req) => {
      const link = scriptedLink(req.as === "host" ? 0 : 1);
      links.push(link);
      return { ok: true, link: link as unknown as RelayLink };
    });
    const host = { start: vi.fn(async () => ({ ok: true }) as const), stop: vi.fn() };
    const sessions = createSessions({
      registry, grants, settings, host, openOnRelay: scripted, digestOf: async () => DIGEST, removing: () => false, now: () => Date.now(),
      importLimits: { maxFiles: 10, maxBytes: 1_000 },
    });

    // A session this Lobby hosts, and a join to another that waits for its host.
    const opened = await sessions.open("notes");
    if (!opened.ok) throw new Error(opened.reason);
    const { text } = invitation("other");
    const read = readInvitation(text);
    if (!read.ok) throw new Error(read.reason);
    const joining = sessions.join(read.invitation, "Ada", { sawAddressNotice: true });
    await until(() => links.length === 2 && links[1]!.listening);
    expect(links.some((l) => l.over)).toBe(false);

    await sessions.closeAll();
    expect(links.every((l) => l.over)).toBe(true);
    expect(host.stop).toHaveBeenCalledWith(opened.session);
    await expect(joining).resolves.toMatchObject({ ok: false });
    expect(sessions.of("notes")).toBeUndefined();
    expect(sessions.inSession("other")).toBe(false);
  });
});
