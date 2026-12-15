import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { directWords } from "../../src/main/microapps/words";
import { writeInvitation } from "../../src/main/sessions/invitation";
import { newSessionKey } from "../../src/main/sessions/seal";
import {
  BIN, current, hasPage, heard, hook, hostContents, inHost, inPage, inSettings, listenIn, LOADED, type Lobby, open, openPage, PAGE_URL, PROBE, send,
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
// beforeOpen runs once the page is open, before its session is.
async function hosting(opts?: Opts, beforeOpen?: () => Promise<void>): Promise<{ hostPage: Page; invitation: string }> {
  two = await startTwoLobbys(opts);
  const hostPage = await openPage(two.host);
  await listenIn(hostPage);
  await beforeOpen?.();
  expect(await open(hostPage)).toEqual({ ok: true });
  const invitation = await hook(two.host, "invitation", PROBE);
  expect(invitation).toMatch(/^lobby:join#/);
  return { hostPage, invitation: invitation! };
}

// The guest's way in: the review, its approval with shared-sessions on, then the join itself, and its page opened.
async function joinedPair(opts?: Opts, name = "Guest", beforeOpen?: () => Promise<void>): Promise<{ hostPage: Page; guestPage: Page; guestView: number; you: number }> {
  const { hostPage, invitation } = await hosting(opts, beforeOpen);
  return guestJoins(hostPage, invitation, opts, name);
}

async function guestJoins(hostPage: Page, invitation: string, opts?: Opts, name = "Guest"): Promise<{ hostPage: Page; guestPage: Page; guestView: number; you: number }> {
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
// In the settings view given, or in one opened from the board.
async function sharedView(lobby: Lobby, open?: number): Promise<number> {
  const view = open ?? await settingsView(lobby);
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

// ---- the header of an open microapp in a session (Task 102), on each app's board page, clicked through its DOM

const REMOVE_NOTE = "They can join again with the invitation. To keep them out, end the session and start a new one.";
const SENTINEL = "nothing copied yet";
type Header = { control: { letters: { text: string; title: string }[]; expanded: string | null } | null; mark: boolean; title: string };
type Panel = {
  head: string; line: string; here: string;
  who: { name: string; trail: string; remove: boolean }[];
  buttons: string[];
  ask: { q: string; d: string; buttons: string[] } | null;
};
// The control in the bar, and session-probe's tab: its mark and its title.
const header = (lobby: Lobby) => lobby.board.evaluate((id): Header => {
  const control = document.querySelector<HTMLElement>(".x-sess");
  const tab = document.querySelector<HTMLElement>(`.x-apptab[data-id="${id}"]`);
  return {
    control: control && {
      letters: [...control.querySelectorAll<HTMLElement>(".x-people > span")].map((s) => ({ text: s.textContent ?? "", title: s.title })),
      expanded: control.getAttribute("aria-expanded"),
    },
    mark: tab?.querySelector(".ic.mark") != null,
    title: tab?.title ?? "",
  };
}, PROBE);
const NO_HEADER = { control: null, mark: false };
// The session row, or null while it is closed.
const panel = (lobby: Lobby) => lobby.board.evaluate((): Panel | null => {
  const p = document.querySelector<HTMLElement>(".x-sesspanel");
  if (!p) return null;
  const text = (sel: string, from: ParentNode = p) => from.querySelector(sel)?.textContent ?? "";
  const ask = p.querySelector(".ask");
  return {
    head: text(".ph .n"), line: text(".ph .d"), here: text(".mh"),
    who: [...p.querySelectorAll(".who")].map((w) => ({ name: text(".n", w), trail: text(".trail", w), remove: w.querySelector("button") !== null })),
    // Trimmed: an icon's own markup holds spaces.
    buttons: [...p.querySelectorAll(":scope > button")].map((b) => (b.textContent ?? "").trim()),
    ask: ask && { q: text(".q", ask), d: text(".d", ask), buttons: [...ask.querySelectorAll("button")].map((b) => b.textContent ?? "") },
  };
});
const boardSession = (lobby: Lobby) => lobby.board.evaluate((id) =>
  (window as unknown as { lobbyBoard: { session(id: string): Promise<unknown> } }).lobbyBoard.session(id), PROBE);
const peopleIn = async (lobby: Lobby) => ((await boardSession(lobby)) as { people: unknown[] } | undefined)?.people.length;
const readClipboard = (lobby: Lobby) => lobby.app.evaluate(({ clipboard }) => clipboard.readText());
const writeClipboard = (lobby: Lobby, text: string) => lobby.app.evaluate(({ clipboard }, t) => clipboard.writeText(t), text);
const rowButton = (lobby: Lobby, name: string) => lobby.board.locator(".x-sesspanel").getByRole("button", { name, exact: true });

async function openRow(lobby: Lobby): Promise<void> {
  const control = lobby.board.locator(".x-sess");
  await expect(control).toBeVisible(LOADED);
  await control.click();
  await expect(lobby.board.locator(".x-sesspanel")).toBeVisible();
}

// What this task draws lies inside the bar, since the microapp's page covers everything below it; each ask's note and
// buttons fit across it too; and every word that acts is a button's, since the bar drags the window elsewhere.
const ACTS = ["Remove", "Copy invitation", "Copied", "End session", "Leave session", "Cancel"];
const outsideBar = (lobby: Lobby) => lobby.board.evaluate((acts) => {
  const bar = document.querySelector("header.x-bar")!.getBoundingClientRect();
  const named = (e: Element) => `${e.tagName}.${e.getAttribute("class") ?? ""} "${(e.textContent ?? "").slice(0, 24)}"`;
  const wrong: string[] = [];
  for (const e of document.querySelectorAll(".x-sess, .x-sess *, .x-sesspanel, .x-sesspanel *")) {
    const r = e.getBoundingClientRect();
    if (r.bottom > bar.bottom || r.top < bar.top) wrong.push(`not inside the bar's height: ${named(e)}`);
  }
  for (const e of document.querySelectorAll(".x-sesspanel .ask .d, .x-sesspanel .ask button")) {
    const r = e.getBoundingClientRect();
    if (r.left < bar.left || r.right > bar.right) wrong.push(`not inside the bar's width: ${named(e)}`);
  }
  const control = document.querySelector(".x-sess");
  if (control && control.tagName !== "BUTTON") wrong.push(`not a button: ${named(control)}`);
  const panel = document.querySelector(".x-sesspanel");
  if (panel) {
    const walk = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (acts.includes((n.textContent ?? "").trim()) && !n.parentElement?.closest("button")) wrong.push(`not a button: ${named(n.parentElement!)}`);
    }
  }
  return wrong;
}, ACTS);

test("an open microapp in a session shows who is here, each name as plain text", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  await joinedPair(undefined, MARKUP_NAME, async () => {
    // Its tab is there, and no session yet: no control.
    await expect.poll(async () => (await header(two!.host)).title, LOADED).toBe("Session probe");
    expect(await header(two!.host)).toMatchObject(NO_HEADER);
  });

  for (const lobby of [two!.host, two!.guest]) {
    await expect.poll(() => header(lobby), LOADED).toEqual({
      control: { letters: [{ text: "H", title: "Host" }, { text: "<", title: MARKUP_NAME }], expanded: "false" },
      mark: true, title: "Session probe · in a session",
    });
    // The guest's name is text: no element was made from it.
    expect(await lobby.board.evaluate(() => document.querySelectorAll("header.x-bar b").length)).toBe(0);
  }

  await openRow(two!.host);
  expect(await panel(two!.host)).toEqual({
    head: "Session probe", line: "Hosting", here: "Here · 2",
    who: [{ name: "Host", trail: "You · host", remove: false }, { name: MARKUP_NAME, trail: "", remove: true }],
    buttons: ["Copy invitation", "End session"], ask: null,
  });
  expect((await header(two!.host)).control?.expanded).toBe("true");
  expect(await outsideBar(two!.host)).toEqual([]);
  expect(await two!.host.board.evaluate(() => document.querySelectorAll("header.x-bar b").length)).toBe(0);

  await openRow(two!.guest);
  expect(await outsideBar(two!.guest)).toEqual([]);
});

test("Copy invitation puts an invitation on the clipboard that the other Lobby can join with", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage } = await hosting();
  await writeClipboard(two!.host, SENTINEL);

  await openRow(two!.host);
  await rowButton(two!.host, "Copy invitation").click();
  await expect(rowButton(two!.host, "Copied")).toBeVisible();
  const copied = await readClipboard(two!.host);
  expect(copied).toMatch(/^lobby:join#/);
  expect(copied).toBe(await hook(two!.host, "invitation", PROBE));

  // The guest joins with exactly what was copied, through the review and its approval.
  await guestJoins(hostPage, copied);
  for (const lobby of [two!.host, two!.guest]) {
    await expect.poll(async () => (await header(lobby)).control?.letters.map((l) => l.title), LOADED).toEqual(["Host", "Guest"]);
  }
});

test("the host removes a guest and the list updates on both sides", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  await joinedPair();
  await expect.poll(async () => (await header(two!.guest)).mark, LOADED).toBe(true);
  await openRow(two!.host);
  await expect.poll(async () => (await panel(two!.host))?.who.length, LOADED).toBe(2);

  await two!.host.board.locator(".x-sesspanel .who").filter({ hasText: "Guest" }).getByRole("button").click();
  await rowButton(two!.host, "Remove").click();

  await expect.poll(async () => (await panel(two!.host))?.who.map((w) => w.name), LOADED).toEqual(["Host"]);
  expect((await header(two!.host)).control?.letters).toEqual([{ text: "H", title: "Host" }]);
  await expect.poll(() => header(two!.guest), LOADED).toMatchObject(NO_HEADER);
  expect(await boardSession(two!.guest)).toBeUndefined();
});

test("where the host removes someone, the page says they can join again while the invitation exists", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  await joinedPair();
  await openRow(two!.host);
  await expect.poll(async () => (await panel(two!.host))?.who.length, LOADED).toBe(2);

  await two!.host.board.locator(".x-sesspanel .who").filter({ hasText: "Guest" }).getByRole("button").click();
  expect((await panel(two!.host))?.ask).toEqual({ q: "Remove Guest?", d: REMOVE_NOTE, buttons: ["Cancel", "Remove"] });
  expect(await outsideBar(two!.host)).toEqual([]);
  // Asking removes nobody.
  for (const lobby of [two!.host, two!.guest]) expect(await peopleIn(lobby)).toBe(2);

  await rowButton(two!.host, "Cancel").click();
  expect((await panel(two!.host))?.ask).toBeNull();
  expect((await panel(two!.host))?.who.map((w) => w.name)).toEqual(["Host", "Guest"]);
  for (const lobby of [two!.host, two!.guest]) expect(await peopleIn(lobby)).toBe(2);
});

test("a guest sees Leave and no Remove", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  await joinedPair();
  await openRow(two!.guest);
  await openRow(two!.host);
  await expect.poll(async () => (await panel(two!.host))?.who.length, LOADED).toBe(2);

  expect(await panel(two!.guest)).toEqual({
    head: "Session probe", line: "Joined · hosted by Host", here: "Here · 2",
    who: [{ name: "Host", trail: "Host", remove: false }, { name: "Guest", trail: "", remove: false }],
    buttons: ["Leave session"], ask: null,
  });
  expect(await outsideBar(two!.guest)).toEqual([]);

  await rowButton(two!.guest, "Leave session").click();
  await expect.poll(() => header(two!.guest), LOADED).toMatchObject(NO_HEADER);
  expect(await panel(two!.guest)).toBeNull();
  // The host's board reads each second: the guest is gone from its row without a click.
  await expect.poll(async () => (await panel(two!.host))?.who.map((w) => w.name), { timeout: 5_000 }).toEqual(["Host"]);
});

test("ending the session clears the header on both sides", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  await joinedPair();
  await expect.poll(async () => (await header(two!.guest)).mark, LOADED).toBe(true);
  await openRow(two!.host);

  // One click asks, and ends nothing.
  await rowButton(two!.host, "End session").click();
  expect((await panel(two!.host))?.ask).toEqual({ q: "End Session probe?", d: "Everyone in it is taken out.", buttons: ["Cancel", "End session"] });
  expect(await outsideBar(two!.host)).toEqual([]);
  for (const lobby of [two!.host, two!.guest]) expect(await boardSession(lobby)).toBeDefined();

  await rowButton(two!.host, "End session").click();
  for (const lobby of [two!.host, two!.guest]) {
    await expect.poll(() => header(lobby), LOADED).toMatchObject(NO_HEADER);
    expect(await panel(lobby)).toBeNull();
    expect(await boardSession(lobby)).toBeUndefined();
  }
});

test("the board page never holds the invitation's text", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  await hosting();
  const board = two!.host.board;

  expect(await board.evaluate((id) =>
    (window as unknown as { lobbyBoard: { copyInvitation(id: string): Promise<unknown> } }).lobbyBoard.copyInvitation(id), PROBE)).toBeUndefined();
  await writeClipboard(two!.host, SENTINEL);
  await openRow(two!.host);
  await rowButton(two!.host, "Copy invitation").click();
  await expect(rowButton(two!.host, "Copied")).toBeVisible();

  const copied = await readClipboard(two!.host);
  expect(copied).toBe(await hook(two!.host, "invitation", PROBE));
  const html = await board.evaluate(() => document.documentElement.outerHTML);
  expect(html).not.toContain(copied);
  expect(html).not.toContain("lobby:join#");
});

// ---- the join page of the guest's settings view (Task 101), driven through its DOM

const NOT_INVITATION = "An invitation must start with lobby:join# and hold an invitation written by Lobby.";
const NO_NAME = "Choose a name to join with.";
const NAME_TAKEN = "Someone in this session already uses that name.";
const FROM_LINK = "This invitation came from a link. Nothing has joined yet.";
const REPLACED = "Another invitation came from a link and replaced the one you were looking at. Check what it says before you join.";
// Longer than the page's SETTLE_MS (400 ms): a press sooner than that after an invitation is put on screen does nothing.
const SETTLED = 500;
const PREFIX = "lobby:join#";
const LONG_NAME = "0123456789".repeat(4);
// The Electron executable and the app's folder, for a second start with a link, as links.spec.ts makes one.
const ELECTRON = require("electron") as unknown as string;
const LOBBY = path.join(__dirname, "../..");
const SETTINGS_URL = "lobby-app://settings/";

type JoinPage = {
  crumbs: string[]; h1: string; text: string; area: string | null; pasteError: string; said: string | null; relay: string;
  from: string; callouts: { kind: string; text: string }[]; nameError: string; primary: { text: string; disabled: boolean } | null;
  switches: { key: string; on: boolean }[]; bold: number; values: string[];
};
// What the settings view's section shows: its crumbs, title, the invitation's summary, the callouts, the name's refusal,
// the primary button and the switches, read from its DOM as text.
const joinPage = (lobby: Lobby, view: number) => inSettings<JoinPage>(lobby, view, `(() => {
  const c = document.querySelector(".s-content");
  const rows = [...c.querySelectorAll(".x-set")];
  const detail = (label) => rows.find((r) => r.querySelector(".grow > .l")?.textContent === label)?.querySelector(".grow > .d")?.textContent ?? "";
  const primary = c.querySelector(".c-btn.primary");
  return {
    crumbs: [...c.querySelectorAll(".c-crumbs > button, .c-crumbs > .cur")].map((e) => e.textContent),
    h1: c.querySelector("h1")?.textContent ?? "",
    text: c.textContent,
    area: c.querySelector("textarea")?.value ?? null,
    pasteError: c.querySelector(".s-paste .c-help")?.textContent ?? "",
    said: c.querySelector(".x-set .s-said")?.textContent ?? null,
    relay: detail("Relay"),
    from: detail("From"),
    // Its words alone: the icon's own markup holds spaces.
    callouts: [...c.querySelectorAll(".c-callout")].map((e) => ({ kind: e.className.replace("c-callout", "").trim(), text: e.querySelector(":scope > span").textContent })),
    nameError: c.querySelector('[data-refusal="join-name"]')?.textContent ?? "",
    primary: primary && { text: primary.textContent, disabled: primary.disabled },
    switches: [...c.querySelectorAll(".c-switch")].map((s) => ({ key: s.dataset.key, on: s.getAttribute("aria-checked") === "true" })),
    bold: c.querySelectorAll("b").length,
    values: [...document.querySelectorAll("input, textarea")].map((e) => e.value),
  };
})()`);

// The join page, reached as the person reaches it: Shared sessions, then its Paste invitation button.
// The board reloads its widgets after a microapp is added, so a test that has just added one goes on in the settings view
// it added it from, which stays open, rather than asking the board for another.
async function joinView(lobby: Lobby, open?: number): Promise<number> {
  const view = await sharedView(lobby, open);
  await click(lobby, view, "paste-invitation");
  await expect.poll(async () => (await joinPage(lobby, view)).h1, LOADED).toBe("Join a session");
  return view;
}
// Text put in a field as pasting or typing does: the value, then an input event.
const typeInto = (lobby: Lobby, view: number, key: string, text: string) => inSettings(lobby, view, `(() => {
  const field = document.querySelector('[data-key=${JSON.stringify(key)}]');
  field.value = ${JSON.stringify(text)};
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`);
const paste = (lobby: Lobby, view: number, text: string) => typeInto(lobby, view, "join:text", text);
const typeName = (lobby: Lobby, view: number, name: string) => typeInto(lobby, view, "join:name", name);
const installed = async (lobby: Lobby, view: number) =>
  (await inSettings<{ id: string }[]>(lobby, view, "window.lobbySettings.microapps()")).map((m) => m.id);
const peopleOf = async (page: Page) => ((await current(page)) as Now).people.map((p) => p.name);
// How many settings views the app holds: none once one has closed.
const settingsViews = (lobby: Lobby) => lobby.app.evaluate(({ webContents }, url) =>
  webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.getURL().startsWith(url)).length, SETTINGS_URL);
// The settings view Lobby opened by itself, once its page holds window.lobbySettings.
async function openedSettings(lobby: Lobby): Promise<number> {
  let id: number | undefined;
  await expect.poll(async () => {
    id = await lobby.app.evaluate(({ webContents }, url) =>
      webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL().startsWith(url))?.id, SETTINGS_URL);
    if (id === undefined) return "none";
    return inSettings<string>(lobby, id, "typeof window.lobbySettings").catch(() => "loading");
  }, LOADED).toBe("object");
  return id!;
}
// The host's invitation with one field changed, written again as Lobby writes one: base64url of its JSON after the prefix.
function rewrite(invitation: string, change: (fields: { relay: string; microapp: { name: string } }) => void): string {
  const fields = JSON.parse(Buffer.from(invitation.slice(PREFIX.length), "base64url").toString("utf8"));
  change(fields);
  return PREFIX + Buffer.from(JSON.stringify(fields), "utf8").toString("base64url");
}
// The review on the page: shared-sessions switched on, then Add and join once the review has settled.
async function addAndJoin(lobby: Lobby, view: number): Promise<void> {
  await expect.poll(async () => (await joinPage(lobby, view)).crumbs.at(-1), LOADED).toBe("Review");
  await click(lobby, view, "join:switch:shared-sessions");
  await expect.poll(async () => (await joinPage(lobby, view)).primary, LOADED).toEqual({ text: "Add and join", disabled: false });
  await lobby.board.waitForTimeout(SETTLED);
  await click(lobby, view, "join:approve");
}
// Presses the given buttons, in the settings page itself, the moment an element matching `when` holds `text`: as soon as
// it is drawn, which no click from outside the page could be. An input is pressed with Enter. window.pressedSoon is true
// once they are pressed.
const pressAsSoonAs = (lobby: Lobby, view: number, when: string, text: string, keys: string[]) => inSettings(lobby, view, `(() => {
  const watch = new MutationObserver(() => {
    if (![...document.querySelectorAll(${JSON.stringify(when)})].some((e) => e.textContent === ${JSON.stringify(text)})) return;
    watch.disconnect();
    for (const key of ${JSON.stringify(keys)}) {
      const e = document.querySelector('[data-key="' + key + '"]');
      if (e instanceof HTMLInputElement) e.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      else e.click();
    }
    window.pressedSoon = true;
  });
  watch.observe(document.querySelector(".s-content"), { childList: true, subtree: true });
  return true;
})()`);
// A second start of the app with a lobby: link, which hands it to the running app and exits, as links.spec.ts shows.
async function secondStart(lobby: Lobby, link: string): Promise<void> {
  const child = spawn(ELECTRON, [LOBBY, link], { env: { ...lobby.env, LOBBY_E2E_QUIET: "1" }, stdio: "ignore" });
  try {
    expect(await new Promise<number | null>((resolve) => child.on("close", (c) => resolve(c)))).toBe(0);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}
// Links handed to the running app back to back, in one turn of its main process, as macOS gives each lobby: link it opens.
const linksAtOnce = (lobby: Lobby, links: string[]) => lobby.app.evaluate(({ app }, all) => {
  for (const url of all) app.emit("open-url", { preventDefault: () => undefined }, url);
}, links);
// A link's invitation to session-probe on a made-up relay, which a link must name: it is read without the tests' loopback
// flag. Nothing contacts that relay.
function linkInvitation(host = "relay.example.com"): { text: string; secrets: string[] } {
  const key = newSessionKey();
  const text = writeInvitation({
    relay: `wss://${host}/lobby`, session: randomBytes(16).toString("hex"), key,
    microapp: { id: PROBE, name: "Session probe", digest: "d".repeat(64) },
  });
  return { text, secrets: [text.slice(PREFIX.length), Buffer.from(key.bytes).toString("base64url")] };
}

test("pasting an invitation shows the microapp's name as plain text and the relay's host, and joins nothing yet", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { invitation } = await hosting();
  const view = await joinView(two!.guest);
  const before = two!.accepted();

  await paste(two!.guest, view, rewrite(invitation, (i) => {
    i.microapp.name = "<b>Probe</b>";
  }));
  await expect.poll(async () => (await joinPage(two!.guest, view)).said, LOADED).toBe("<b>Probe</b>");
  const page = await joinPage(two!.guest, view);
  expect(page.bold).toBe(0);
  expect(page.relay).toBe(`127.0.0.1:${new URL(two!.relay).port}`);
  expect(page.primary).toEqual({ text: "Review and join…", disabled: false });
  // Relay-only is on: no address notice.
  expect(page.callouts).toEqual([]);
  expect(two!.accepted()).toBe(before);
  expect(await list(two!.guest, view)).toEqual([]);
  expect(await installed(two!.guest, view)).not.toContain(PROBE);

  // A wss relay with a backslash in it: the host shown is the one Lobby would connect to, and nothing of the rest.
  await paste(two!.guest, view, rewrite(invitation, (i) => {
    i.relay = "wss://good.example\\@evil.example/lobby";
  }));
  await expect.poll(async () => (await joinPage(two!.guest, view)).relay, LOADED).toBe("good.example");
  expect((await joinPage(two!.guest, view)).text).not.toContain("evil.example");
  expect(two!.accepted()).toBe(before);
  expect(await list(two!.guest, view)).toEqual([]);
});

test("text that is not an invitation shows Lobby's own words", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  two = await startTwoLobbys();
  const view = await joinView(two.guest);
  const before = two.accepted();

  await paste(two.guest, view, "Join my game! code: 4471");
  await expect.poll(async () => (await joinPage(two!.guest, view)).pasteError, LOADED).toBe(NOT_INVITATION);
  const page = await joinPage(two.guest, view);
  expect(page.said).toBeNull();
  expect(page.text).not.toContain("What the invitation says");
  expect(page.primary).toEqual({ text: "Join", disabled: true });
  expect(two.accepted()).toBe(before);
});

test("a guest who lacks the microapp sees the normal import review, and after approving joins", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage, invitation } = await hosting();
  const view = await joinView(two!.guest);
  await paste(two!.guest, view, invitation);
  await expect.poll(async () => (await joinPage(two!.guest, view)).primary, LOADED).toEqual({ text: "Review and join…", disabled: false });

  await click(two!.guest, view, "join:go");
  await expect.poll(async () => (await joinPage(two!.guest, view)).crumbs, LOADED).toEqual(["Shared sessions", "Join a session", "Review"]);
  const review = await joinPage(two!.guest, view);
  expect(review.h1).toBe("Session probe");
  expect(review.from).toContain(`127.0.0.1:${new URL(two!.relay).port}`);
  expect(review.switches).toContainEqual({ key: "join:switch:shared-sessions", on: false });
  expect(review.primary).toEqual({ text: "Add and join", disabled: true });
  // Nothing is installed before the person approves.
  expect(await installed(two!.guest, view)).not.toContain(PROBE);
  expect(await list(two!.guest, view)).toEqual([]);

  // Shared sessions switched on and Add and join pressed the moment the review is drawn: too soon, so nothing is added.
  await click(two!.guest, view, "join:cancel-review");
  await expect.poll(async () => (await joinPage(two!.guest, view)).crumbs, LOADED).toEqual(["Shared sessions", "Join a session"]);
  await pressAsSoonAs(two!.guest, view, ".c-crumbs .cur", "Review", ["join:switch:shared-sessions", "join:approve"]);
  await two!.guest.board.waitForTimeout(SETTLED);
  await click(two!.guest, view, "join:go");
  await expect.poll(() => inSettings(two!.guest, view, "window.pressedSoon === true"), LOADED).toBe(true);
  await two!.guest.board.waitForTimeout(1_000);
  const early = await joinPage(two!.guest, view);
  expect(early.crumbs.at(-1)).toBe("Review");
  expect(early.switches).toContainEqual({ key: "join:switch:shared-sessions", on: true });
  expect(early.primary).toEqual({ text: "Add and join", disabled: false });
  expect(await installed(two!.guest, view)).not.toContain(PROBE);

  // Pressed again once it has settled, it adds the microapp and joins.
  await click(two!.guest, view, "join:approve");
  await expect.poll(() => peopleOf(hostPage), LOADED).toHaveLength(2);
  await expect.poll(() => settingsViews(two!.guest), LOADED).toBe(0);
  const again = await settingsView(two!.guest);
  expect(await installed(two!.guest, again)).toContain(PROBE);
  expect(await list(two!.guest, again)).toEqual([expect.objectContaining({ microapp: PROBE, role: "guest" })]);
});

test("joining opens the microapp's page in the session", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage, invitation } = await hosting();
  // The guest has the microapp already: added through the review a join gives, and approved without joining.
  const first = await settingsView(two!.guest);
  const offered = await join(first, invitation);
  if (!("review" in offered)) throw new Error(`no review: ${JSON.stringify(offered)}`);
  expect(await inSettings(two!.guest, first, `window.lobbySettings.approveImport(${JSON.stringify(offered.review.token)}, ["shared-sessions"])`))
    .toEqual({ ok: true, id: PROBE });
  expect(hasPage(two!.guest)).toBe(false);

  const view = await joinView(two!.guest, first);
  await paste(two!.guest, view, invitation);
  await expect.poll(async () => (await joinPage(two!.guest, view)).primary, LOADED).toEqual({ text: "Join", disabled: false });
  expect((await joinPage(two!.guest, view)).said).toBe("Session probe");
  await click(two!.guest, view, "join:go");

  await expect.poll(() => settingsViews(two!.guest), LOADED).toBe(0);
  await expect.poll(() => hasPage(two!.guest), LOADED).toBe(true);
  const guestPage = await openPage(two!.guest);
  expect(await current(guestPage)).toMatchObject({ role: "guest", state: "live" });
  await expect.poll(() => peopleOf(hostPage), LOADED).toEqual(["Host", "Guest"]);
});

test("an invitation to a session that ended says so and imports nothing", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage, invitation } = await hosting();
  const hostView = await settingsView(two!.host);
  await inSettings(two!.host, hostView, `window.lobbySettings.sessions.leave(${JSON.stringify(PROBE)})`);
  await expect.poll(() => gone(hostPage), LOADED).toBe(true);

  const view = await joinView(two!.guest);
  await paste(two!.guest, view, invitation);
  await expect.poll(async () => (await joinPage(two!.guest, view)).primary, LOADED).toEqual({ text: "Review and join…", disabled: false });
  await click(two!.guest, view, "join:go");
  await expect.poll(async () => (await joinPage(two!.guest, view)).callouts, LOADED)
    .toEqual([{ kind: "danger", text: "This session is not open on the relay. Nothing was added or opened." }]);
  const page = await joinPage(two!.guest, view);
  expect(page.crumbs).toEqual(["Shared sessions", "Join a session"]);
  expect(page.switches).toEqual([]);
  expect(await installed(two!.guest, view)).not.toContain(PROBE);
  expect(await list(two!.guest, view)).toEqual([]);
  const staging = path.join(two!.guest.userData, "staging");
  expect(fs.existsSync(staging) ? fs.readdirSync(staging) : []).toEqual([]);
});

test("the name field refuses an empty name and trims a long one", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage, invitation } = await hosting();
  const view = await joinView(two!.guest);
  await paste(two!.guest, view, invitation);
  await expect.poll(async () => (await joinPage(two!.guest, view)).primary, LOADED).toEqual({ text: "Review and join…", disabled: false });
  // The saved name fills the field in.
  expect((await joinPage(two!.guest, view)).values).toContain("Guest");

  const before = two!.accepted();
  await typeName(two!.guest, view, "");
  await click(two!.guest, view, "join:go");
  await expect.poll(async () => (await joinPage(two!.guest, view)).nameError, LOADED).toBe(NO_NAME);
  expect((await joinPage(two!.guest, view)).crumbs).toEqual(["Shared sessions", "Join a session"]);
  expect(two!.accepted()).toBe(before);
  expect(await list(two!.guest, view)).toEqual([]);
  expect(await installed(two!.guest, view)).not.toContain(PROBE);

  // Typing clears the refusal; a 40-character name joins as its first 32.
  await typeName(two!.guest, view, LONG_NAME);
  expect((await joinPage(two!.guest, view)).nameError).toBe("");
  await click(two!.guest, view, "join:go");
  await addAndJoin(two!.guest, view);
  await expect.poll(() => peopleOf(hostPage), LOADED).toEqual(["Host", LONG_NAME.slice(0, 32)]);
});

test("a name someone already uses shows Lobby's words and lets the person pick another", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage, invitation } = await hosting();
  const view = await joinView(two!.guest);
  await paste(two!.guest, view, invitation);
  await expect.poll(async () => (await joinPage(two!.guest, view)).primary, LOADED).toEqual({ text: "Review and join…", disabled: false });

  await typeName(two!.guest, view, "HOST");
  await click(two!.guest, view, "join:go");
  await addAndJoin(two!.guest, view);
  // Added, then refused for its name: back on the join page, which now says the person has it.
  await expect.poll(async () => (await joinPage(two!.guest, view)).nameError, LOADED).toBe(NAME_TAKEN);
  const page = await joinPage(two!.guest, view);
  expect(page.crumbs).toEqual(["Shared sessions", "Join a session"]);
  expect(page.primary).toEqual({ text: "Join", disabled: false });
  expect(page.callouts).toEqual([]);
  expect(await list(two!.guest, view)).toEqual([]);
  expect(await peopleOf(hostPage)).toEqual(["Host"]);

  await typeName(two!.guest, view, "Guest");
  expect((await joinPage(two!.guest, view)).nameError).toBe("");
  await click(two!.guest, view, "join:go");
  await expect.poll(() => peopleOf(hostPage), LOADED).toEqual(["Host", "Guest"]);
});

test("an invitation that arrived as a link is already filled in, and nothing has joined", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  two = await startTwoLobbys();
  const before = two.accepted();
  const { text, secrets } = linkInvitation();
  await secondStart(two.guest, text);

  const view = await openedSettings(two.guest);
  await expect.poll(async () => (await joinPage(two!.guest, view)).said, LOADED).toBe("Session probe");
  const page = await joinPage(two.guest, view);
  expect(page.h1).toBe("Join a session");
  expect(page.callouts).toEqual([{ kind: "", text: FROM_LINK }]);
  expect(page.relay).toBe("relay.example.com");
  expect(page.primary).toEqual({ text: "Review and join…", disabled: false });
  expect(page.area).toBe("");
  for (const secret of secrets) {
    expect(page.text).not.toContain(secret);
    for (const value of page.values) expect(value).not.toContain(secret);
  }
  expect(two.accepted()).toBe(before);
  expect(await list(two.guest, view)).toEqual([]);
  expect(await installed(two.guest, view)).not.toContain(PROBE);
});

test("the address notice is shown before Join, and not with stay on the relay on", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(240_000);
  const notice = [{ kind: "warning", text: directWords() }];

  // Relay-only on (the default): no notice, and Join joins.
  const { hostPage, invitation } = await hosting();
  let view = await joinView(two!.guest);
  await paste(two!.guest, view, invitation);
  await expect.poll(async () => (await joinPage(two!.guest, view)).said, LOADED).toBe("Session probe");
  expect((await joinPage(two!.guest, view)).callouts).toEqual([]);
  await click(two!.guest, view, "join:go");
  await addAndJoin(two!.guest, view);
  await expect.poll(() => peopleOf(hostPage), LOADED).toEqual(["Host", "Guest"]);
  await expect.poll(() => settingsViews(two!.guest), LOADED).toBe(0);

  // The guest leaves and keeps session-probe. Its join page is drawn with relay-only on, which is then switched off behind
  // it: Join is answered with the notice's words, and nothing joins.
  view = await joinView(two!.guest);
  await inSettings(two!.guest, view, `window.lobbySettings.sessions.leave(${JSON.stringify(PROBE)})`);
  await expect.poll(() => peopleOf(hostPage), LOADED).toEqual(["Host"]);
  await paste(two!.guest, view, invitation);
  await expect.poll(async () => (await joinPage(two!.guest, view)).primary, LOADED).toEqual({ text: "Join", disabled: false });
  expect((await joinPage(two!.guest, view)).callouts).toEqual([]);
  expect(await inSettings(two!.guest, view, "window.lobbySettings.sessions.setSettings({ relayOnly: false })")).toEqual({ ok: true });
  await click(two!.guest, view, "join:go");
  await expect.poll(async () => (await joinPage(two!.guest, view)).callouts, LOADED).toEqual(notice);
  expect(await list(two!.guest, view)).toEqual([]);
  expect(await peopleOf(hostPage)).toEqual(["Host"]);

  // With relay-only off from the start, the notice is there before Join, and Join joins.
  await two!.close();
  two = undefined;
  const again = await hosting({ guest: { relayOnly: false } });
  view = await joinView(two!.guest);
  await paste(two!.guest, view, again.invitation);
  await expect.poll(async () => (await joinPage(two!.guest, view)).said, LOADED).toBe("Session probe");
  expect((await joinPage(two!.guest, view)).callouts).toEqual(notice);
  await click(two!.guest, view, "join:go");
  await addAndJoin(two!.guest, view);
  await expect.poll(() => peopleOf(again.hostPage), LOADED).toEqual(["Host", "Guest"]);
  await expect.poll(() => settingsViews(two!.guest), LOADED).toBe(0);
});

test("a link that replaces the invitation on screen says so, and a press on Join right after it joins nothing", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage, invitation } = await hosting();
  // The guest has the microapp, so a press on Join for the host's invitation would join at once.
  const first = await settingsView(two!.guest);
  const offered = await join(first, invitation);
  if (!("review" in offered)) throw new Error(`no review: ${JSON.stringify(offered)}`);
  expect(await inSettings(two!.guest, first, `window.lobbySettings.approveImport(${JSON.stringify(offered.review.token)}, ["shared-sessions"])`))
    .toEqual({ ok: true, id: PROBE });
  const view = await joinView(two!.guest, first);
  await paste(two!.guest, view, invitation);
  await expect.poll(async () => (await joinPage(two!.guest, view)).primary, LOADED).toEqual({ text: "Join", disabled: false });
  const before = two!.accepted();

  // A link arrives while the person is looking at it, and Join and Enter in the name field are pressed the moment the
  // link's invitation is drawn, with a name in the field.
  expect(await inSettings(two!.guest, view, `document.querySelector('[data-key="join:name"]').value`)).toBe("Guest");
  await pressAsSoonAs(two!.guest, view, ".c-callout > span", FROM_LINK, ["join:go", "join:name"]);
  const { text, secrets } = linkInvitation();
  await secondStart(two!.guest, text);
  await expect.poll(() => inSettings(two!.guest, view, "window.pressedSoon === true"), LOADED).toBe(true);
  await two!.guest.board.waitForTimeout(1_000);

  // The page says the invitation was replaced, shows what the new one says, and the press did nothing.
  const page = await joinPage(two!.guest, view);
  expect(page.callouts).toEqual([{ kind: "warning", text: REPLACED }, { kind: "", text: FROM_LINK }]);
  expect(page.said).toBe("Session probe");
  expect(page.relay).toBe("relay.example.com");
  expect(page.primary).toEqual({ text: "Review and join…", disabled: false });
  expect(page.crumbs.at(-1)).toBe("Join a session");
  expect(page.nameError).toBe("");
  expect(page.area).toBe("");
  for (const secret of secrets) for (const value of [page.text, ...page.values]) expect(value).not.toContain(secret);
  expect(two!.accepted()).toBe(before);
  expect(await list(two!.guest, view)).toEqual([]);
  expect(hasPage(two!.guest)).toBe(false);
  expect(await peopleOf(hostPage)).toEqual(["Host"]);
});

test("two links back to back, also the same link twice, still say they replaced the invitation on screen", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage, invitation } = await hosting();
  const view = await joinView(two!.guest);
  const before = two!.accepted();
  const pasted = async () => {
    await paste(two!.guest, view, invitation);
    await expect.poll(async () => (await joinPage(two!.guest, view)).relay, LOADED).toMatch(/^127\.0\.0\.1:/);
    expect((await joinPage(two!.guest, view)).callouts).toEqual([]);
  };

  // The same link twice, while the pasted invitation is on screen.
  await pasted();
  const same = linkInvitation("relay-one.example.com");
  await linksAtOnce(two!.guest, [same.text, same.text]);
  await expect.poll(async () => (await joinPage(two!.guest, view)).relay, LOADED).toBe("relay-one.example.com");
  const once = await joinPage(two!.guest, view);
  expect(once.callouts).toEqual([{ kind: "warning", text: REPLACED }, { kind: "", text: FROM_LINK }]);
  expect(once.area).toBe("");

  // Two links, while a pasted invitation is on screen again: the second is shown, with the warning.
  await click(two!.guest, view, "join:cancel");
  const again = await joinView(two!.guest, view);
  expect(again).toBe(view);
  await pasted();
  const first = linkInvitation("relay-two.example.com");
  const second = linkInvitation("relay-three.example.com");
  await linksAtOnce(two!.guest, [first.text, second.text]);
  await expect.poll(async () => (await joinPage(two!.guest, view)).relay, LOADED).toBe("relay-three.example.com");
  const page = await joinPage(two!.guest, view);
  expect(page.callouts).toEqual([{ kind: "warning", text: REPLACED }, { kind: "", text: FROM_LINK }]);
  for (const secret of [...same.secrets, ...first.secrets, ...second.secrets]) {
    for (const value of [page.text, ...page.values]) expect(value).not.toContain(secret);
  }
  expect(two!.accepted()).toBe(before);
  expect(await list(two!.guest, view)).toEqual([]);
  expect(await peopleOf(hostPage)).toEqual(["Host"]);
});

// ---- a microapp's own Join: Lobby's join box (ADR 0062), driven through its own window

const ASK_URL = "lobby-app://ask/";
const askWindow = (lobby: Lobby) => lobby.app.windows().find((w) => !w.isClosed() && w.url().startsWith(ASK_URL));

test("a page's join() shows Lobby's join box, which joins the invitation pasted in it, and the page never sees it", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  const { hostPage, invitation } = await hosting();
  // The guest gets the microapp first, through the normal review, and joins nothing yet.
  const view = await settingsView(two!.guest);
  const offered = await join(view, invitation);
  if (!("review" in offered)) throw new Error(`no review: ${JSON.stringify(offered)}`);
  expect(await inSettings(two!.guest, view, `window.lobbySettings.approveImport(${JSON.stringify(offered.review.token)}, ["shared-sessions"])`))
    .toEqual({ ok: true, id: PROBE });
  const guestPage = await openPage(two!.guest);
  await listenIn(guestPage);

  // With no click or key press first, no box. (Run from the main process: Playwright's own evaluate counts as a gesture.)
  const noClick = <T>(code: string) => two!.guest.app.evaluate(({ webContents }, [url, js]) =>
    webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.getURL() === url)!.executeJavaScript(js as string, false), [PAGE_URL, code] as const) as Promise<T>;
  await expect.poll(() => noClick("navigator.userActivation.isActive"), LOADED).toBe(false);
  expect(await noClick("window.lobby.shared.join()"))
    .toEqual({ ok: false, reason: "Lobby's join box opens only right after the person clicks or presses a key." });
  expect(askWindow(two!.guest)).toBeUndefined();

  // Right after a click, the box: text that is not an invitation is said in it, and the box stays.
  await guestPage.mouse.click(5, 5);
  await inPage(guestPage, "window.joining = window.lobby.shared.join(); true");
  await expect.poll(() => askWindow(two!.guest) !== undefined, LOADED).toBe(true);
  let box = askWindow(two!.guest)!;
  await expect(box.locator("#a-title")).toHaveText("Join a session of Session probe", LOADED);
  await expect(box.locator("#a-join-name")).toHaveValue("Guest");
  await box.locator("#a-join-text").fill("not an invitation");
  await expect(box.locator("#a-join-go")).toBeEnabled();
  await box.locator("#a-join-go").click();
  await expect.poll(async () => {
    box = askWindow(two!.guest)!;
    return box ? box.locator("#a-join-error").textContent() : "";
  }, LOADED).toBe("An invitation must start with lobby:join# and hold an invitation written by Lobby.");
  await expect(box.locator("#a-join-text")).toHaveValue("not an invitation");

  // The host's invitation, pasted in the box, joins; the page learns only that it did.
  await box.locator("#a-join-text").fill(invitation);
  await box.locator("#a-join-name").fill("Grace");
  await expect(box.locator("#a-join-go")).toBeEnabled();
  await box.locator("#a-join-go").click();
  expect(await inPage(guestPage, "window.joining")).toEqual({ ok: true });
  const now = await current(guestPage) as Now;
  expect(now.role).toBe("guest");
  await expect.poll(async () => ((await current(hostPage)) as Now).people.map((p) => p.name), LOADED).toEqual(["Host", "Grace"]);
  expect(await inPage(guestPage, "document.documentElement.outerHTML")).not.toContain(invitation.slice("lobby:join#".length));

  // In a session, join() shows no box.
  await guestPage.mouse.click(5, 5);
  expect(await inPage(guestPage, "window.lobby.shared.join()")).toEqual({ ok: false, reason: "That microapp is already in a session." });
  expect(askWindow(two!.guest)).toBeUndefined();
});

test("Cancel in Lobby's join box joins nothing and tells the page", async () => {
  test.skip(!BIN, "LOBBY_RELAY_BIN is not set");
  test.setTimeout(120_000);
  await hosting();
  const view = await settingsView(two!.guest);
  const offered = await join(view, await hook(two!.host, "invitation", PROBE) as string);
  if (!("review" in offered)) throw new Error(`no review: ${JSON.stringify(offered)}`);
  await inSettings(two!.guest, view, `window.lobbySettings.approveImport(${JSON.stringify(offered.review.token)}, ["shared-sessions"])`);
  const guestPage = await openPage(two!.guest);
  await guestPage.mouse.click(5, 5);
  await inPage(guestPage, "window.joining = window.lobby.shared.join(); true");
  await expect.poll(() => askWindow(two!.guest) !== undefined, LOADED).toBe(true);
  await askWindow(two!.guest)!.locator("#a-cancel").click();
  expect(await inPage(guestPage, "window.joining")).toEqual({ ok: false, reason: "The person did not join." });
  expect(await current(guestPage)).toBe("undefined");
});
