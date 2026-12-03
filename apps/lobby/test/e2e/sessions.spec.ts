import { expect, test, type Page } from "@playwright/test";
import {
  BIN, current, hasPage, heard, hook, hostContents, inHost, inSettings, listenIn, LOADED, type Lobby, open, openPage, PROBE, send,
  settingsView, startTwoLobbys, type TwoLobbys,
} from "./two-lobbys";

// Two Lobbys and the real relay on one machine (stage 4 Task 95). The host's session-probe page opens a session, and the
// guest, who lacks the microapp, joins from its settings view with the host's invitation, through the normal review.
// host.js is the fixture's shared counter: each { add, id } from anyone adds to it, is listed on the host page's
// window.applied, and every page is told the new { count }. A test waits on what it can see, never on a fixed time,
// except where the relay's own 30 seconds are the point.
const UNREACHABLE = "The relay could not be reached.";
const HOST = { participant: 0, name: "Host" };

let two: TwoLobbys | undefined;

test.afterEach(async () => {
  await two?.close();
  two = undefined;
});

type Staged = { token: string; id: string; source: { kind: string }; asks: { key: string; startOn: boolean }[] };
type Now = { role: string; you: number; state: string; people: { participant: number; name: string }[] };

const join = (view: number, invitation: string) =>
  inSettings<{ ok: boolean; reason?: string } | { review: Staged }>(two!.guest, view, `window.lobbySettings.sessions.join(${JSON.stringify(invitation)}, "Guest")`);
const gone = async (page: Page) => (await current(page)) === "undefined";
const stateOf = async (page: Page) => {
  const now = await current(page);
  return now === "undefined" ? "ended" : (now as Now).state;
};

// Both apps started, and the host's page in a session of its own. Its invitation is read through the main process.
async function hosting(): Promise<{ hostPage: Page; invitation: string }> {
  two = await startTwoLobbys();
  const hostPage = await openPage(two.host);
  await listenIn(hostPage);
  expect(await open(hostPage)).toEqual({ ok: true });
  const invitation = await hook(two.host, "invitation", PROBE);
  expect(invitation).toMatch(/^lobby:join#/);
  return { hostPage, invitation: invitation! };
}

// The guest's way in: the review, its approval with shared-sessions on, then the join itself, and its page opened.
async function joinedPair(): Promise<{ hostPage: Page; guestPage: Page; guestView: number; you: number }> {
  const { hostPage, invitation } = await hosting();
  const guestView = await settingsView(two!.guest);
  const offered = await join(guestView, invitation);
  if (!("review" in offered)) throw new Error(`no review: ${JSON.stringify(offered)}`);
  expect(await inSettings(two!.guest, guestView, `window.lobbySettings.approveImport(${JSON.stringify(offered.review.token)}, ["shared-sessions"])`))
    .toEqual({ ok: true, id: PROBE });
  expect(await join(guestView, invitation)).toEqual({ ok: true });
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
