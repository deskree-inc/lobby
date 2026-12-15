import os from "node:os";
import { expect, test, type Page } from "@playwright/test";
import { JOIN_PAGE } from "../../src/main/sessions/invitation";
import {
  BIN, current, hook, inPage, inSettings, LOADED, type Lobby, type LobbySpec, open, openPage, PAGE_URL, PROBE, settingsView, startLobbys,
} from "./two-lobbys";

// The eight-player measurement (stage 4 Task 98): one host and LOBBY_PLAYERS - 1 guests (8 in all unless it says
// otherwise), every one a Lobby on this machine through two-lobbys.ts, with the relay the test started on loopback and
// the discovery address empty. Run twice, each time with a fresh relay and fresh apps: once direct, once relay-only.
// Each guest's session-probe page sends { beat, at } as a fast message 30 times a second for 60 seconds; host.js
// batches what it gets every 10 ms and sends it to everyone, and each guest page notes the delay of every other guest's
// beat from its `at`, both read from performance.timeOrigin + performance.now(). It prints one line of JSON a run and
// writes nothing: the numbers go into docs/experiments/eight-players.md by hand. Not a *.spec.ts, so only
// eight.config.ts runs it.
const PLAYERS = Number(process.env.LOBBY_PLAYERS ?? "8");
const PER_SECOND = 30;
const SENDING_MS = 60_000;
const AFTER_MS = 3_000;                                          // from the last beat sent until the numbers are read
const DIRECT_MS = 30_000;                                        // from a guest's join for its path to become direct

type Path = "direct" | "relay-only";
type Now = { you: number; people: unknown[]; path: string };
type Taken = { sent: number; received: number; delays: number[] };

const sleep = (page: Page, ms: number) => page.waitForTimeout(ms);
const percentile = (sorted: number[], p: number) => sorted.length === 0 ? null : sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
const tenth = (n: number | null) => n === null ? null : Math.round(n * 10) / 10;

// What each guest page runs: it keeps every other guest's beat as it comes, and sends its own when told to start.
const MEASURE = `(async () => {
  const you = (await window.lobby.shared.current()).you;
  const m = window.measure = { sent: 0, got: new Set(), delays: [] };
  window.lobby.shared.onMessage((data) => {
    const now = performance.timeOrigin + performance.now();
    if (typeof data !== "object" || data === null || !Array.isArray(data.beats)) return;
    for (const b of data.beats) {
      if (b.from === you) continue;
      m.delays.push(now - b.at);
      m.got.add(b.from + ":" + b.beat);
    }
  });
  m.start = (perSecond, ms) => new Promise((resolve) => {
    const every = 1000 / perSecond;
    const total = Math.round((ms / 1000) * perSecond);
    const begin = performance.now();
    const next = () => {
      if (m.sent >= total) return resolve();
      window.lobby.shared.send({ beat: m.sent, at: performance.timeOrigin + performance.now() }, { fast: true });
      m.sent++;
      setTimeout(next, Math.max(0, begin + m.sent * every - performance.now()));
    };
    next();
  });
  m.take = () => ({ sent: m.sent, received: m.got.size, delays: m.delays });
})()`;

// The host app's processor use since the last call, summed over all its processes, in percent of one core. Electron
// gives each process's share of the whole machine (one core busy for a second reads 10 on 10 cores), so the sum is
// multiplied by the machine's cores.
const hostCpu = async (host: Lobby) =>
  os.cpus().length * await host.app.evaluate(({ app }) => app.getAppMetrics().reduce((n, x) => n + x.cpu.percentCPUUsage, 0));

async function waitFor(check: () => Promise<boolean>, until: number, page: Page): Promise<boolean> {
  for (;;) {
    if (await check()) return true;
    if (Date.now() >= until) return false;
    await sleep(page, 250);
  }
}

async function measure(path: Path) {
  const relayOnly = path === "relay-only";
  const specs: LobbySpec[] = [{ name: "Host", probe: true, relayOnly }];
  for (let i = 1; i < PLAYERS; i++) specs.push({ name: `Guest ${i}`, probe: true, relayOnly });
  const lobbys = await startLobbys(specs);
  try {
    const [host, ...guests] = lobbys.lobbies;
    const hostPage = await openPage(host);
    expect(await open(hostPage)).toEqual({ ok: true });
    const invitation = await hook(host, "invitation", PROBE);
    expect(invitation?.startsWith(JOIN_PAGE)).toBe(true);

    // The guests join one after another, each with the microapp already installed, so none goes through a review.
    const pages: Page[] = [];
    const joinedAt: number[] = [];
    for (const guest of guests) {
      const view = await settingsView(guest);
      const notice = relayOnly ? "" : ", { sawAddressNotice: true }";
      expect(await inSettings(guest, view, `window.lobbySettings.sessions.join(${JSON.stringify(invitation)}, ${JSON.stringify(guest.name)}${notice})`))
        .toEqual({ ok: true });
      joinedAt.push(Date.now());
      const page = await openPage(guest);
      // Each guest stands for a person with Lobby in front: its page's timers are not slowed when other windows cover it.
      await guest.app.evaluate(({ webContents }, url) => {
        for (const c of webContents.getAllWebContents()) if (!c.isDestroyed() && c.getURL() === url) c.setBackgroundThrottling(false);
      }, PAGE_URL);
      await inPage(page, MEASURE);
      pages.push(page);
    }
    await expect.poll(async () => ((await current(hostPage)) as Now).people.length, LOADED).toBe(PLAYERS);

    let allDirect: boolean | null = null;
    if (!relayOnly) {
      allDirect = true;
      for (const [i, page] of pages.entries()) {
        if (!await waitFor(async () => ((await current(page)) as Now).path === "direct", joinedAt[i] + DIRECT_MS, hostPage)) allDirect = false;
      }
    }

    // Sending, with the host's processor use sampled once a second meanwhile.
    await hostCpu(host);
    const samples: number[] = [];
    let sending = true;
    const sampling = (async () => {
      while (sending) {
        await sleep(hostPage, 1_000);
        if (sending) samples.push(await hostCpu(host));
      }
    })();
    await Promise.all(pages.map((page) => inPage(page, `window.measure.start(${PER_SECOND}, ${SENDING_MS})`)));
    sending = false;
    await sampling;
    await sleep(hostPage, AFTER_MS);

    const taken = await Promise.all(pages.map((page) => inPage<Taken>(page, "window.measure.take()")));
    const people = ((await current(hostPage)) as Now).people.length;
    const guestsIn = (await Promise.all(pages.map((page) => current(page)))).every((now) => now !== "undefined");
    const endings = await Promise.all(lobbys.lobbies.map((lobby) => hook(lobby, "ended", PROBE)));
    const connected = people === PLAYERS && guestsIn && endings.every((e) => e === undefined);

    const sent = taken.reduce((n, t) => n + t.sent, 0);
    const expected = sent * (guests.length - 1);
    const received = taken.reduce((n, t) => n + t.received, 0);
    const delays = taken.flatMap((t) => t.delays).sort((a, b) => a - b);
    return {
      players: PLAYERS, path, connected, allDirect, sent, expected, received, lost: expected - received,
      medianMs: tenth(percentile(delays, 0.5)), p95Ms: tenth(percentile(delays, 0.95)),
      hostCpuMeanPercent: tenth(samples.length === 0 ? null : samples.reduce((n, x) => n + x, 0) / samples.length),
      hostCpuPeakPercent: tenth(samples.length === 0 ? null : Math.max(...samples)),
    };
  } finally {
    await lobbys.close();
  }
}

test("eight players, direct and relay-only", async () => {
  if (!BIN) throw new Error("LOBBY_RELAY_BIN is not set: build the relay and name its binary there");
  if (!Number.isInteger(PLAYERS) || PLAYERS < 2) throw new Error("LOBBY_PLAYERS must be a whole number of at least 2");
  test.setTimeout(20 * 60_000);
  for (const path of ["direct", "relay-only"] as const) console.log(JSON.stringify(await measure(path)));
});
