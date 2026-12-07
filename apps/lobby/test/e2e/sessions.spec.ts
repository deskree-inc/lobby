import { expect, test, type Page } from "@playwright/test";
import {
  BIN, current, hasPage, heard, hook, hostContents, inHost, inSettings, listenIn, LOADED, type Lobby, open, openPage, PROBE, send,
  settingsView, startTwoLobbys, stopDirect, transportPages, type TwoLobbys,
} from "./two-lobbys";

// Two Lobbys and the real relay on one machine (stage 4 Task 95). The host's session-probe page opens a session, and the
// guest, who lacks the microapp, joins from its settings view with the host's invitation, through the normal review.
// host.js is the fixture's shared counter: each { add, id } from anyone adds to it, is listed on the host page's
// window.applied, and every page is told the new { count }. A test waits on what it can see, never on a fixed time,
// except where a span of time is the point: the relay's own 30 seconds, or how long a path stays as it is. Both apps are
// relay-only unless a test of the direct path (Task 98) turns it off for either; a guest without it joins having seen the
// address notice.
const UNREACHABLE = "The relay could not be reached.";
const HOST = { participant: 0, name: "Host" };

let two: TwoLobbys | undefined;

test.afterEach(async () => {
  await two?.close();
  two = undefined;
});

type Staged = { token: string; id: string; source: { kind: string }; asks: { key: string; startOn: boolean }[] };
type Now = { role: string; you: number; state: string; people: { participant: number; name: string }[]; path: string };
type Opts = Parameters<typeof startTwoLobbys>[0];
const NOT_RELAY_ONLY = { host: { relayOnly: false }, guest: { relayOnly: false } };

const join = (view: number, invitation: string, opts: Opts = {}, name = "Guest") => {
  const notice = opts.guest?.relayOnly === false ? ", { sawAddressNotice: true }" : "";
  return inSettings<{ ok: boolean; reason?: string } | { review: Staged }>(two!.guest, view,
    `window.lobbySettings.sessions.join(${JSON.stringify(invitation)}, ${JSON.stringify(name)}${notice})`);
};
const gone = async (page: Page) => (await current(page)) === "undefined";
const stateOf = async (page: Page) => {
  const now = await current(page);
  return now === "undefined" ? "ended" : (now as Now).state;
};

// Both apps started, and the host's page in a session of its own. Its invitation is read through the main process.
async function hosting(opts?: Opts): Promise<{ hostPage: Page; invitation: string }> {
  two = await startTwoLobbys(opts);
  const hostPage = await openPage(two.host);
  await listenIn(hostPage);
  expect(await open(hostPage)).toEqual({ ok: true });
  const invitation = await hook(two.host, "invitation", PROBE);
  expect(invitation).toMatch(/^lobby:join#/);
  return { hostPage, invitation: invitation! };
}

// The guest's way in: the review, its approval with shared-sessions on, then the join itself, and its page opened.
async function joinedPair(opts?: Opts, name = "Guest"): Promise<{ hostPage: Page; guestPage: Page; guestView: number; you: number }> {
  const { hostPage, invitation } = await hosting(opts);
  const guestView = await settingsView(two!.guest);
  const offered = await join(guestView, invitation, opts, name);
  if (!("review" in offered)) throw new Error(`no review: ${JSON.stringify(offered)}`);
  expect(await inSettings(two!.guest, guestView, `window.lobbySettings.approveImport(${JSON.stringify(offered.review.token)}, ["shared-sessions"])`))
    .toEqual({ ok: true, id: PROBE });
  expect(await join(guestView, invitation, opts, name)).toEqual({ ok: true });
  const guestPage = await openPage(two!.guest);
  await listenIn(guestPage);
  const now = await current(guestPage) as Now;
  expect(now.role).toBe("guest");
  await expect.poll(async () => ((await current(hostPage)) as Now).people.length, LOADED).toBe(2);
  return { hostPage, guestPage, guestView, you: now.you };
}

test("a host opens a session and a guest who lacks the microapp is offered it through the normal review", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { invitation } = await hosting();
  const view = await settingsView(two!.guest);

  const offered = await join(view, invitation);
  if (!("review" in offered)) throw new Error(`no review: ${JSON.stringify(offered)}`);
  expect(offered.review.id).toBe(PROBE);
  expect(offered.review.source.kind).toBe("session");
  expect(offered.review.asks).toContainEqual(expect.objectContaining({ key: "shared-sessions", startOn: false }));

  // Nothing is installed, joined or opened before the person approves.
  expect(await inSettings(two!.guest, view, "window.lobbySettings.sessions.list()")).toEqual([]);
  expect(hasPage(two!.guest)).toBe(false);
  expect(await inSettings(two!.guest, view, `window.lobbySettings.sessions.readInvitation(${JSON.stringify(invitation)})`))
    .toMatchObject({ ok: true, microapp: { id: PROBE }, have: false });
});

test("after approving, the guest joins and both see two people", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage, guestPage, you } = await joinedPair();

  const people = [HOST, { participant: you, name: "Guest" }];
  expect(you).toBeGreaterThan(0);
  expect(await current(hostPage)).toEqual({ role: "host", you: 0, state: "live", people, path: "relay" });
  expect(await current(guestPage)).toEqual({ role: "guest", you, state: "live", people, path: "relay" });
});

test("a change made by the guest reaches the host's page and back through host.js", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage, guestPage, you } = await joinedPair();

  expect(await send(guestPage, { add: 1, id: 1 })).toEqual({ ok: true });
  await expect.poll(async () => (await heard(guestPage)).messages, LOADED).toEqual([{ count: 1 }]);
  await expect.poll(async () => (await heard(hostPage)).messages, LOADED).toEqual([{ count: 1 }]);
  expect(await inHost(two!.host, "window.applied")).toEqual([{ from: you, id: 1 }]);
});

test("the host removes the guest, whose page is told the session ended", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage, guestPage, you } = await joinedPair();
  const hostView = await settingsView(two!.host);

  await inSettings(two!.host, hostView, `window.lobbySettings.sessions.remove(${JSON.stringify(PROBE)}, ${you})`);
  await expect.poll(async () => (await heard(guestPage)).changes.at(-1), LOADED).toBe("undefined");
  expect(await current(guestPage)).toBe("undefined");
  await expect.poll(async () => ((await current(hostPage)) as Now).people, LOADED).toEqual([HOST]);
});

test("the host quitting ends the session for the guest", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { guestPage } = await joinedPair();

  await two!.closeApp(two!.host);
  await expect.poll(async () => (await heard(guestPage)).changes.at(-1), LOADED).toBe("undefined");
  expect(await current(guestPage)).toBe("undefined");
});

test("cutting both connections for five seconds reconnects both, and no change is lost or applied twice", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(150_000);
  const { hostPage, guestPage } = await joinedPair();
  const pages = [hostPage, guestPage];

  // Two changes just before the cut, and two while both are reconnecting.
  expect(await send(guestPage, { add: 1, id: 1 })).toEqual({ ok: true });
  expect(await send(guestPage, { add: 1, id: 2 })).toEqual({ ok: true });
  const cut = two!.cut(5_000);
  for (const page of pages) await expect.poll(() => stateOf(page), LOADED).toBe("reconnecting");
  expect(await send(guestPage, { add: 1, id: 3 })).toEqual({ ok: true });
  expect(await send(guestPage, { add: 1, id: 4 })).toEqual({ ok: true });
  // Both were sent while the guest was still away from the relay.
  expect(await stateOf(guestPage)).toBe("reconnecting");
  await cut;

  for (const page of pages) await expect.poll(() => stateOf(page), { timeout: 30_000 }).toBe("live");
  const counts = [1, 2, 3, 4].map((count) => ({ count }));
  await expect.poll(() => inHost(two!.host, "window.applied.map((a) => a.id)"), { timeout: 30_000 }).toEqual([1, 2, 3, 4]);
  for (const page of pages) await expect.poll(async () => (await heard(page)).messages, { timeout: 30_000 }).toEqual(counts);
  // Nothing more arrives once everything is acknowledged.
  for (const page of pages) expect((await heard(page)).messages).toEqual(counts);
  expect(await inHost(two!.host, "window.applied.map((a) => a.id)")).toEqual([1, 2, 3, 4]);
});

test("restarting the relay, which forgets the session, ends it for both with words that say so", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage, guestPage } = await joinedPair();

  await two!.restartRelay();
  for (const page of [hostPage, guestPage]) await expect.poll(() => gone(page), { timeout: 30_000 }).toBe(true);
  for (const lobby of [two!.host, two!.guest]) expect(await hook(lobby, "ended", PROBE)).toBe(UNREACHABLE);
});

test("stopping the relay for good ends the session for both after thirty seconds", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(180_000);
  const { hostPage, guestPage } = await joinedPair();
  const pages = [hostPage, guestPage];
  const lobbies: Lobby[] = [two!.host, two!.guest];

  // The relay's 30 seconds run from the drop, which comes after this moment.
  const stoppedAt = Date.now();
  await two!.stopRelay();
  for (const page of pages) await expect.poll(() => stateOf(page), LOADED).toBe("reconnecting");
  // Still in the session 20 seconds on: checked over and over until then, and once more after.
  while (Date.now() - stoppedAt < 20_000) {
    for (const page of pages) expect(await stateOf(page)).toBe("reconnecting");
    await hostPage.waitForTimeout(1_000);
  }
  for (const page of pages) expect(await stateOf(page)).toBe("reconnecting");
  // Ended by 45 seconds on, in the relay client's words.
  for (const page of pages) {
    await expect.poll(() => gone(page), { timeout: Math.max(1, stoppedAt + 45_000 - Date.now()) }).toBe(true);
  }
  for (const lobby of lobbies) expect(await hook(lobby, "ended", PROBE)).toBe(UNREACHABLE);
});

test("with the permission switched off mid-session the session ends", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage, guestPage } = await joinedPair();
  const contents = await hostContents(two!.host);
  expect(contents).toBeDefined();
  const hostView = await settingsView(two!.host);

  await inSettings(two!.host, hostView, `window.lobbySettings.setPermission(${JSON.stringify(PROBE)}, "shared-sessions", false)`);
  for (const page of [hostPage, guestPage]) await expect.poll(() => gone(page), LOADED).toBe(true);
  await expect.poll(() => hostContents(two!.host), LOADED).toBeUndefined();
});

// ---- the direct path on one machine (Task 98): the real transport page in each app, with the discovery address empty

const DIRECT = { timeout: 30_000 };                              // the attempt alone may take ten seconds
const pathOf = async (page: Page) => {
  const now = await current(page);
  return now === "undefined" ? "ended" : (now as Now).path;
};
const counts = (n: number) => Array.from({ length: n }, (_, i) => ({ count: i + 1 }));

test("the guest's path becomes direct", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage, guestPage, you } = await joinedPair(NOT_RELAY_ONLY);

  for (const page of [hostPage, guestPage]) await expect.poll(() => pathOf(page), DIRECT).toBe("direct");
  for (const lobby of [two!.host, two!.guest]) expect(await transportPages(lobby)).toBe(1);
  expect(await send(guestPage, { add: 1, id: 1 })).toEqual({ ok: true });
  await expect.poll(() => inHost(two!.host, "window.applied"), LOADED).toEqual([{ from: you, id: 1 }]);
  for (const page of [hostPage, guestPage]) await expect.poll(async () => (await heard(page)).messages, LOADED).toEqual([{ count: 1 }]);
});

test("with relay-only on at the guest, the path stays relay and no peer connection is made", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  // The host would go direct; the guest, relay-only, joins with no address notice and never answers its try.
  const { hostPage, guestPage, you } = await joinedPair({ host: { relayOnly: false } });
  const pages = [hostPage, guestPage];

  // Longer than the ten seconds an attempt has, checked over and over: still the relay, and no transport page anywhere.
  const joinedAt = Date.now();
  while (Date.now() - joinedAt < 13_000) {
    for (const page of pages) expect(await pathOf(page)).toBe("relay");
    for (const lobby of [two!.host, two!.guest]) expect(await transportPages(lobby)).toBe(0);
    await hostPage.waitForTimeout(500);
  }
  expect(await send(guestPage, { add: 1, id: 1 })).toEqual({ ok: true });
  await expect.poll(() => inHost(two!.host, "window.applied"), LOADED).toEqual([{ from: you, id: 1 }]);
  for (const page of pages) await expect.poll(async () => (await heard(page)).messages, LOADED).toEqual([{ count: 1 }]);
  for (const page of pages) expect(await pathOf(page)).toBe("relay");
  for (const lobby of [two!.host, two!.guest]) expect(await transportPages(lobby)).toBe(0);
});

test("stopping the direct connection mid-session falls back to the relay and the counter is still right", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(150_000);
  const { hostPage, guestPage } = await joinedPair(NOT_RELAY_ONLY);
  const pages = [hostPage, guestPage];
  for (const page of pages) await expect.poll(() => pathOf(page), DIRECT).toBe("direct");

  // Two changes while direct, then the guest's transport page goes, and two more at once.
  for (const id of [1, 2]) expect(await send(guestPage, { add: 1, id })).toEqual({ ok: true });
  await stopDirect(two!.guest);
  for (const id of [3, 4]) expect(await send(guestPage, { add: 1, id })).toEqual({ ok: true });
  for (const page of pages) await expect.poll(() => pathOf(page), DIRECT).toBe("relay");
  expect(await send(guestPage, { add: 1, id: 5 })).toEqual({ ok: true });

  await expect.poll(() => inHost(two!.host, "window.applied.map((a) => a.id)"), DIRECT).toEqual([1, 2, 3, 4, 5]);
  for (const page of pages) await expect.poll(async () => (await heard(page)).messages, DIRECT).toEqual(counts(5));
  // Nothing more arrives once everything is acknowledged.
  for (const page of pages) expect((await heard(page)).messages).toEqual(counts(5));
  expect(await inHost(two!.host, "window.applied.map((a) => a.id)")).toEqual([1, 2, 3, 4, 5]);
  expect(await transportPages(two!.guest)).toBe(0);
});

test("stopping the relay while direct leaves the session running", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(150_000);
  const { hostPage, guestPage } = await joinedPair(NOT_RELAY_ONLY);
  const pages = [hostPage, guestPage];
  const lobbies: Lobby[] = [two!.host, two!.guest];
  for (const page of pages) await expect.poll(() => pathOf(page), DIRECT).toBe("direct");

  // For 20 seconds after the stop, inside the relay client's 30, checked over and over: both still in the session and
  // direct, neither ended, and three changes sent at different moments all arrive, each once.
  const stoppedAt = Date.now();
  await two!.stopRelay();
  const sendAt = [2_000, 8_000, 14_000];
  let sent = 0;
  let deliveredAt: number | undefined;
  while (Date.now() - stoppedAt < 20_000) {
    if (sent < sendAt.length && Date.now() - stoppedAt >= sendAt[sent]) {
      sent++;
      expect(await send(guestPage, { add: 1, id: sent })).toEqual({ ok: true });
    }
    for (const page of pages) {
      expect(await current(page)).not.toBe("undefined");
      expect(await pathOf(page)).toBe("direct");
    }
    for (const lobby of lobbies) expect(await hook(lobby, "ended", PROBE)).toBeUndefined();
    if (deliveredAt === undefined && JSON.stringify(await inHost(two!.host, "window.applied.map((a) => a.id)")) === "[1,2,3]") {
      const all = await Promise.all(pages.map(async (page) => JSON.stringify((await heard(page)).messages)));
      if (all.every((m) => m === JSON.stringify(counts(3)))) deliveredAt = Date.now() - stoppedAt;
    }
    await hostPage.waitForTimeout(500);
  }
  expect(deliveredAt).toBeLessThan(20_000);
  expect(await inHost(two!.host, "window.applied.map((a) => a.id)")).toEqual([1, 2, 3]);
  for (const page of pages) expect((await heard(page)).messages).toEqual(counts(3));
});

// ---- the settings view's Open now list (Task 115), on each app's Shared sessions section, reached by its hash

type Row = { label: string; detail: string; people: { text: string; title: string }[]; keys: string[] };
// Each app's settings view switched to Shared sessions with its hash: the same document, never reloaded.
async function sharedView(lobby: Lobby): Promise<number> {
  const view = await settingsView(lobby);
  await inSettings(lobby, view, `location.hash = "#shared"; true`);
  await expect.poll(() => inSettings<string>(lobby, view, "document.querySelector('.s-content h1')?.textContent ?? ''"), LOADED)
    .toBe("Shared sessions");
  return view;
}
const OPEN_NOW = `[...document.querySelectorAll(".s-group")].find((g) => g.querySelector(".c-sh")?.textContent === "Open now")`;
const openNow = (lobby: Lobby, view: number) => inSettings<Row[]>(lobby, view, `[...${OPEN_NOW}.querySelectorAll(".x-set")].map((r) => ({
  label: r.querySelector(".grow > .l").textContent,
  detail: r.querySelector(".grow > .d")?.textContent ?? "",
  people: [...r.querySelectorAll(".s-people > span")].map((s) => ({ text: s.textContent, title: s.title })),
  keys: [...r.querySelectorAll("[data-key]")].map((b) => b.dataset.key),
}))`);
const click = (lobby: Lobby, view: number, key: string) =>
  inSettings(lobby, view, `document.querySelector('[data-key=${JSON.stringify(key)}]').click(); true`);
const list = (lobby: Lobby, view: number) => inSettings<unknown[]>(lobby, view, "window.lobbySettings.sessions.list()");
const NONE: Row[] = [{ label: "No sessions open.", detail: "", people: [], keys: [] }];
const MARKUP_NAME = "<b>G</b>uest";

test("Open now lists a hosted and a joined session, each name as plain text", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  await joinedPair(undefined, MARKUP_NAME);
  const hostView = await sharedView(two!.host);
  const guestView = await sharedView(two!.guest);

  await expect.poll(() => openNow(two!.host, hostView), LOADED).toEqual([{
    label: "Session probe Hosting", detail: "Relay",
    people: [{ text: "H", title: "Host" }, { text: "<", title: MARKUP_NAME }], keys: [`end:${PROBE}`],
  }]);
  await expect.poll(() => openNow(two!.guest, guestView), LOADED).toEqual([{
    label: "Session probe Joined", detail: "Relay · hosted by Host",
    people: [{ text: "H", title: "Host" }, { text: "<", title: MARKUP_NAME }], keys: [`leave:${PROBE}`],
  }]);
  // The guest's name is text on both pages: no element was made from it.
  for (const [lobby, view] of [[two!.host, hostView], [two!.guest, guestView]] as const) {
    expect(await inSettings(lobby, view, `${OPEN_NOW}.querySelectorAll("b").length`)).toBe(0);
  }
});

test("End asks once, then ends the session on both sides", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  await joinedPair();
  const hostView = await sharedView(two!.host);
  const guestView = await sharedView(two!.guest);
  await expect.poll(async () => (await openNow(two!.host, hostView)).map((r) => r.keys), LOADED).toEqual([[`end:${PROBE}`]]);

  // One click asks, and ends nothing.
  await click(two!.host, hostView, `end:${PROBE}`);
  expect(await openNow(two!.host, hostView)).toEqual([{
    label: "End Session probe?", detail: "Everyone in it is taken out.", people: [], keys: [`cancel-end:${PROBE}`, `confirm-end:${PROBE}`],
  }]);
  expect(await list(two!.host, hostView)).toHaveLength(1);
  expect(await list(two!.guest, guestView)).toHaveLength(1);

  await click(two!.host, hostView, `confirm-end:${PROBE}`);
  for (const [lobby, view] of [[two!.host, hostView], [two!.guest, guestView]] as const) {
    await expect.poll(() => openNow(lobby, view), LOADED).toEqual(NONE);
    expect(await list(lobby, view)).toEqual([]);
  }
});

test("Leave takes the guest out and the host's list updates", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  await joinedPair();
  const hostView = await sharedView(two!.host);
  const guestView = await sharedView(two!.guest);
  await expect.poll(async () => (await openNow(two!.guest, guestView)).map((r) => r.keys), LOADED).toEqual([[`leave:${PROBE}`]]);
  await expect.poll(async () => (await openNow(two!.host, hostView))[0]?.people.length, LOADED).toBe(2);

  await click(two!.guest, guestView, `leave:${PROBE}`);
  await expect.poll(() => openNow(two!.guest, guestView), LOADED).toEqual(NONE);
  expect(await list(two!.guest, guestView)).toEqual([]);
  // The host's page reads its list again each second while the section shows: the guest is gone from it without a click.
  await expect.poll(() => openNow(two!.host, hostView), { timeout: 5_000 }).toEqual([{
    label: "Session probe Hosting", detail: "Relay", people: [{ text: "H", title: "Host" }], keys: [`end:${PROBE}`],
  }]);
});
