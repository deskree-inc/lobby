// One mouse and keyboard for several computers (ADR 0095). One computer, the main one, has them; the others join it
// with a code. While sharing is on, the main one watches for the pointer to push against a side where another computer
// sits; then its own system stops seeing the mouse and keyboard, and what they do goes to that computer instead, until
// the pointer comes back, that computer goes away, or the person presses Ctrl, Alt and Escape.
//
// A microapp with the desk permission sees where the computers sit and which are connected, and can arrange them. It
// never sees a key, a click, the clipboard, a code or an address. No Electron here: index.ts hands in the system parts.
import { randomBytes } from "node:crypto";
import type { DeskStatus } from "../../shared/library";
import { clipHash, clipParts, clipReader, type Clip, type Clipboard } from "./clip";
import { CODE_MS, CODE_TRIES, keyOfCode, newCode, readCode, shownCode } from "./code";
import { isToken, type InputEvent, type InputProgram, type StartInput } from "./input";
import { isWayHome, swapped } from "./keys";
import { across, freePlace, isPlace, neighbour, SIDES, type Place, type Side } from "./layout";
import { addressesHere, answerFinds, connect, find, listen, type Link, type Listener } from "./net";
import { cleanName, isId, isOs, isSecret, type Message, type Os } from "./wire";

type Result = { ok: true } | { ok: false; reason: string };
interface Computer { id: string; key: string; name: string; os: Os; at: Place; swap: boolean }
interface Main { id: string; desk: string; key: string; name: string; os: Os; address: string; port: number }
interface Saved { desk: string; on: boolean; clipboard: boolean; computers: Computer[]; main?: Main; token?: string }

export interface DeskCodeDetails { kind: "desk-code"; title: string; note: string; code: string }
export interface DeskJoinDetails { kind: "desk-join"; title: string; note: string; text: string; address: string; error: string }
export type DeskJoinAnswer = { text: string; name: string } | "cancel";   // name holds the address: the join box's shape

export interface DeskDeps {
  name(): string;
  os: Os;
  saved: unknown;                                              // desk.json as it was read, or undefined
  save(content: string): void;                                 // done before it returns, for the person's account alone
  input: StartInput | undefined;                               // undefined where Lobby has no program for this system
  why: string;                                                 // why not, when it is undefined
  mainWhy?: string;                                            // set where this computer can be moved but cannot be the main one
  clipboard: Clipboard;
  allowed(): boolean;                                          // some microapp holds the desk permission
  showCode(details: DeskCodeDetails, paired: Promise<void>): Promise<void>;   // Lobby's dialog; resolves when closed
  askJoin(details: DeskJoinDetails): Promise<DeskJoinAnswer>;
  port: number;
  addresses?: () => string[];
  findTo?: () => string[];                                     // tests ask only this computer
  retryMs?: number;
}

export interface Desk {
  status(): DeskStatus;
  onChange(cb: () => void): () => void;
  add(asker: string): Promise<Result>;
  join(asker: string): Promise<Result>;
  turn(on: boolean): Promise<Result>;
  place(id: unknown, at: unknown): Result;
  change(id: unknown, to: unknown): Result;
  remove(id: unknown): Result;
  leave(): Result;
  setClipboard(on: unknown): Result;
  allowedChanged(): void;
  stop(): void;
}

const MAX_COMPUTERS = 8;
const OFF = "Sharing the mouse and keyboard is switched off for this microapp.";
const NOT_VALID = "That is not valid.";
const UNKNOWN = "That computer is not on this desk.";
const HAS_MAIN = "This computer has joined another one. Leave it first.";
const HAS_COMPUTERS = "This computer shares its own mouse and keyboard. Remove the other computers first.";
const FULL = "A desk holds up to 8 other computers.";
const SHOWING = "Lobby is already showing a code or asking for one.";
const CANCELLED = "The person closed Lobby's dialog.";
const PORT_TAKEN = "Another program on this computer is using the network port Lobby shares through.";
const STOPPED = "The part of Lobby that moves the mouse and keyboard stopped. Turn sharing off and on again.";
const NOTHING_YET = "Add a computer first.";
const fail = (reason: string): Result => ({ ok: false, reason });
const HERE: Place = { x: 0, y: 0 };

function readSaved(raw: unknown): Saved {
  const fresh: Saved = { desk: randomBytes(8).toString("hex"), on: false, clipboard: true, computers: [] };
  if (typeof raw !== "object" || raw === null) return fresh;
  const r = raw as Record<string, unknown>;
  if (!isId(r.desk)) return fresh;
  const computers: Computer[] = [];
  for (const c of Array.isArray(r.computers) ? r.computers as Record<string, unknown>[] : []) {
    if (typeof c !== "object" || c === null || !isId(c.id) || !isSecret(c.key) || !isOs(c.os) || !isPlace(c.at)) continue;
    const at = { x: c.at.x, y: c.at.y };
    if ((at.x === 0 && at.y === 0) || computers.some((o) => o.id === c.id || (o.at.x === at.x && o.at.y === at.y)) || computers.length >= MAX_COMPUTERS) continue;
    computers.push({ id: c.id, key: c.key, name: cleanName(c.name), os: c.os, at, swap: c.swap === true });
  }
  const m = r.main as Record<string, unknown> | undefined;
  const main = typeof m === "object" && m !== null && isId(m.id) && isId(m.desk) && isSecret(m.key) && isOs(m.os) && typeof m.address === "string" && Number.isInteger(m.port)
    ? { id: m.id, desk: m.desk, key: m.key, name: cleanName(m.name), os: m.os, address: m.address, port: m.port as number } : undefined;
  return { desk: r.desk, on: r.on === true, clipboard: r.clipboard !== false, computers: main ? [] : computers, ...(main ? { main } : {}), ...(isToken(r.token) ? { token: r.token } : {}) };
}

export function createDesk(deps: DeskDeps): Desk {
  const saved = readSaved(deps.saved);
  const watchers = new Set<() => void>();
  const changed = () => { for (const cb of [...watchers]) { try { cb(); } catch { /* a watcher's own error */ } } };
  const save = () => { deps.save(`${JSON.stringify(saved, null, 2)}\n`); changed(); };

  // What runs while sharing is on. Each start gets a number, so what an earlier one left behind does nothing.
  let run = 0;
  let running = false;
  let access: "waiting" | "needed" | "ready" = "waiting";
  let trouble = "";
  let program: InputProgram | undefined;
  let falls = 0;                                               // times in a row the program stopped by itself
  let closers: (() => void)[] = [];

  // The main computer's side.
  interface Joined { link: Link; able: boolean; has?: string }  // has: the clipboard it is known to hold
  const joined = new Map<string, Joined>();
  let active: string | undefined;
  const held = new Set<number>();
  const buttons = new Set<number>();
  let pairing: { key: Buffer; tries: number; done(): void } | undefined;
  let clips = 0;

  // The joined computer's side.
  let toMain: Link | undefined;
  let entered = false;
  let has: string | undefined;

  const placeOf = (id: string): Place | undefined => saved.computers.find((c) => c.id === id)?.at;
  const reachable = () => [{ id: "here", at: HERE }, ...saved.computers.filter((c) => joined.get(c.id)?.able)];

  function openSides(): void {
    const sides = SIDES.filter((side) => neighbour(HERE, side, reachable()) !== undefined);
    program?.write(`open ${sides.join(",") || "none"}`);
  }

  // One clipboard task at a time, in the order the messages came.
  let clipTurn: Promise<void> = Promise.resolve();
  const inTurn = (work: () => Promise<void>) => { clipTurn = clipTurn.then(work).catch(() => undefined); };
  const readClip = async (): Promise<{ clip: Clip; hash: string } | undefined> => {
    if (!saved.clipboard) return undefined;
    try {
      const clip = await deps.clipboard.read();
      return clip && { clip, hash: clipHash(clip) };
    } catch {
      return undefined;
    }
  };
  const sendClip = (link: Link, clip: Clip) => { clips += 1; for (const part of clipParts(clip, clips)) link.send(part); };
  // Written here, and read back: a system may keep a picture in other bytes than it was given.
  const takeClip = async (clip: Clip): Promise<string | undefined> => {
    try {
      await deps.clipboard.write(clip);
    } catch {
      return undefined;
    }
    return (await readClip())?.hash;
  };
  const offerClip = (to: Joined) => inTurn(async () => {
    const now = await readClip();
    if (!now || now.hash === to.has) return;
    to.has = now.hash;
    sendClip(to.link, now.clip);
  });

  function goTo(id: string, side: Side, at: number): void {
    const to = joined.get(id);
    if (!to) return;
    if (active === undefined) program?.write("grab");
    else joined.get(active)?.link.send({ t: "leave" });
    active = id;
    to.link.send({ t: "enter", side, at });
    offerClip(to);
    changed();
  }

  function goHome(side?: Side, at?: number): void {
    if (active === undefined) return;
    joined.get(active)?.link.send({ t: "leave" });
    active = undefined;
    held.clear();
    buttons.clear();
    program?.write(side === undefined ? "release" : `release ${side} ${(at ?? 0.5).toFixed(4)}`);
    changed();
  }

  function pushed(from: string, side: Side, at: number): void {
    const place = from === "here" ? HERE : placeOf(from);
    if (place === undefined || buttons.size > 0) return;
    const next = neighbour(place, side, reachable());
    if (next === undefined) return;
    if (next.id === "here") goHome(across(side), at);
    else goTo(next.id, across(side), at);
  }

  // What the mouse and keyboard did, while another computer has them.
  function watched(e: InputEvent): void {
    if (e.t === "hit") { if (active === undefined) pushed("here", e.side, e.at); return; }
    if (e.t === "let-go") { goHome(); return; }
    if (active === undefined) return;
    const link = joined.get(active)?.link;
    if (!link) return;
    if (e.t === "m" || e.t === "w") link.send({ t: e.t, x: e.x, y: e.y });
    else if (e.t === "b") {
      if (e.d) buttons.add(e.n); else buttons.delete(e.n);
      link.send({ t: "b", n: e.n, d: e.d });
    } else if (e.t === "k") {
      if (e.s === 0) held.delete(e.c); else held.add(e.c);
      if (isWayHome(held)) { goHome(); return; }
      const swap = saved.computers.find((c) => c.id === active)?.swap === true;
      link.send({ t: "k", c: swap ? swapped(e.c) : e.c, s: e.s });
    }
  }

  function startProgram(mode: "watch" | "play", mine: number, onEvent: (e: InputEvent) => void, onReady: () => void): void {
    access = "waiting";
    program = deps.input!(mode, saved.token ?? "", (e) => {
      if (mine !== run) return;
      if (e.t === "ready") { access = "ready"; falls = 0; trouble = ""; onReady(); changed(); }
      else if (e.t === "needs-access") { access = "needed"; goHome(); if (mode === "play") toMain?.send({ t: "able", ok: false }); changed(); }
      else if (e.t === "keep") { saved.token = e.token; save(); }
      else if (e.t === "failed") { trouble = e.reason; changed(); }
      else onEvent(e);
    }, () => {
      if (mine !== run) return;
      program = undefined;
      access = "waiting";
      goHome();
      if (mode === "play") toMain?.send({ t: "able", ok: false });
      falls += 1;
      if (falls > 5) { trouble ||= STOPPED; changed(); return; }
      const again = setTimeout(() => { if (mine === run) startProgram(mode, mine, onEvent, onReady); }, 500 * falls);
      closers.push(() => clearTimeout(again));
      changed();
    });
  }

  // A connection that proved it holds the code: one message each way, and it is over.
  function pairWith(link: Link): void {
    const give = setTimeout(() => link.close(), 5000);
    link.onClose(() => clearTimeout(give));
    link.onMessage((m) => {
      const now = pairing;
      const at = freePlace([HERE, ...saved.computers.map((c) => c.at)]);
      if (m.t !== "pair" || !now || at === undefined || saved.computers.length >= MAX_COMPUTERS) { link.close(); return; }
      pairing = undefined;                                     // a code pairs one computer
      const c: Computer = { id: randomBytes(8).toString("hex"), key: randomBytes(32).toString("hex"), name: m.name, os: m.os, at, swap: (m.os === "mac") !== (deps.os === "mac") };
      saved.computers.push(c);
      save();
      link.send({ t: "paired", desk: saved.desk, id: c.id, key: c.key, name: cleanName(deps.name()), os: deps.os });
      now.done();
    });
  }

  function accept(id: string, link: Link): void {
    const c = saved.computers.find((o) => o.id === id);
    if (!c) { link.close(); return; }
    joined.get(id)?.link.close();
    const me: Joined = { link, able: false };
    joined.set(id, me);
    const read = clipReader((clip) => inTurn(async () => {
      if (!saved.clipboard) return;
      me.has = await takeClip(clip);
      const now = active === undefined || active === id ? undefined : joined.get(active);
      if (now) offerClip(now);
    }));
    link.onClose(() => {
      if (joined.get(id) !== me) return;
      if (active === id) goHome();
      joined.delete(id);
      openSides();
      changed();
    });
    link.onMessage((m) => {
      if (joined.get(id) !== me) return;
      if (m.t === "hello") {
        if (c.name !== m.name || c.os !== m.os) { c.name = m.name; c.os = m.os; save(); }
      } else if (m.t === "able") {
        me.able = m.ok;
        if (!m.ok && active === id) goHome();
        openSides();
        changed();
      } else if (m.t === "hit") { if (active === id) pushed(id, m.side, m.at); }
      else if (m.t === "clip") read(m);
    });
    link.send({ t: "hello", v: 1, name: cleanName(deps.name()), os: deps.os });
    changed();
  }

  async function startMain(mine: number): Promise<Result> {
    let listener: Listener;
    try {
      listener = await listen({
        port: deps.port,
        keyOf: (identity) => {
          if (mine !== run) return undefined;
          if (identity === "pair") {
            if (!pairing) return undefined;
            pairing.tries += 1;
            if (pairing.tries > CODE_TRIES) { pairing.done(); pairing = undefined; return undefined; }
            return pairing.key;
          }
          const c = saved.computers.find((o) => o.id === identity);
          return c && Buffer.from(c.key, "hex");
        },
        onLink: (identity, link) => {
          if (mine !== run) link.close();
          else if (identity === "pair") pairWith(link);
          else accept(identity, link);
        },
        onError: () => undefined,
      });
    } catch {
      if (mine === run) { trouble = PORT_TAKEN; changed(); }
      return fail(PORT_TAKEN);
    }
    if (mine !== run) { listener.close(); return { ok: true }; }
    closers.push(() => listener.close());
    void answerFinds({ port: deps.port, tcpPort: listener.port, desk: saved.desk, name: cleanName(deps.name()), pairing: () => pairing !== undefined, joined: () => saved.computers.length > 0 })
      .then((answers) => { if (!answers) return; if (mine === run) closers.push(() => answers.close()); else answers.close(); });
    startProgram("watch", mine, watched, openSides);
    return { ok: true };
  }

  function played(e: InputEvent): void {
    if (e.t === "hit" && entered) toMain?.send({ t: "hit", side: e.side, at: e.at });
  }

  function letGo(): void {
    if (!entered) return;
    entered = false;
    program?.write("leave");
    changed();
  }

  function startJoined(mine: number): void {
    startProgram("play", mine, played, () => toMain?.send({ t: "able", ok: true }));
    let wait = deps.retryMs ?? 1000;
    const hold = (link: Link) => {
      toMain = link;
      wait = deps.retryMs ?? 1000;
      const read = clipReader((clip) => inTurn(async () => { if (saved.clipboard) has = (await takeClip(clip)) ?? has; }));
      link.onClose(() => {
        if (toMain !== link) return;
        letGo();
        toMain = undefined;
        changed();
        later();
      });
      link.onMessage((m: Message) => {
        if (toMain !== link || mine !== run) return;
        if (m.t === "hello") {
          if (saved.main && (saved.main.name !== m.name || saved.main.os !== m.os)) { saved.main.name = m.name; saved.main.os = m.os; save(); }
        } else if (m.t === "enter") {
          entered = true;
          inTurn(async () => { has = (await readClip())?.hash; });
          program?.write(`enter ${m.side} ${m.at.toFixed(4)}`);
          changed();
        } else if (m.t === "clip") read(m);
        else if (!entered) return;                             // nothing moves here until the pointer has come in
        else if (m.t === "m" || m.t === "w") program?.write(`${m.t} ${m.x} ${m.y}`);
        else if (m.t === "b") program?.write(`b ${m.n} ${m.d ? 1 : 0}`);
        else if (m.t === "k") program?.write(`k ${m.c} ${m.s}`);
        else if (m.t === "leave") {
          letGo();
          inTurn(async () => {
            const now = await readClip();
            if (now && now.hash !== has) { has = now.hash; sendClip(link, now.clip); }
          });
        }
      });
      link.send({ t: "hello", v: 1, name: cleanName(deps.name()), os: deps.os });
      link.send({ t: "able", ok: access === "ready" });
      changed();
    };
    const later = () => {
      if (mine !== run) return;
      const timer = setTimeout(() => void attempt(), wait);
      closers.push(() => clearTimeout(timer));
      wait = Math.min(wait * 1.5, 8000);
    };
    const attempt = async () => {
      const m = saved.main;
      if (mine !== run || !m) return;
      const key = Buffer.from(m.key, "hex");
      let link = await connect(m.address, m.port, m.id, key);
      if (!link && mine === run) {
        // Its address may have changed: ask the network where the desk is now.
        for (const f of (await find(m.desk, deps.port, 1200, deps.findTo)).filter((o) => o.desk === m.desk)) {
          if (mine !== run) return;
          link = await connect(f.address, f.port, m.id, key);
          if (link) {
            if (mine === run && (m.address !== f.address || m.port !== f.port)) { m.address = f.address; m.port = f.port; save(); }
            break;
          }
        }
      }
      if (mine !== run) link?.close();
      else if (link) hold(link);
      else later();
    };
    void attempt();
  }

  function halt(): void {
    goHome();
    letGo();
    run += 1;
    running = false;
    const links = [...joined.values()].map((j) => j.link);
    joined.clear();
    for (const link of links) link.close();
    const main = toMain;
    toMain = undefined;
    main?.close();
    for (const close of closers) close();
    closers = [];
    program?.stop();
    program = undefined;
    access = "waiting";
    trouble = "";
    falls = 0;
    pairing?.done();
    pairing = undefined;
  }

  async function begin(): Promise<Result> {
    if (running) return { ok: true };
    if (!deps.input) return fail(deps.why);
    running = true;
    run += 1;
    if (saved.main) { startJoined(run); changed(); return { ok: true }; }
    if (deps.mainWhy) { running = false; return fail(deps.mainWhy); }
    const started = await startMain(run);
    if (!started.ok) running = false;
    changed();
    return started;
  }

  let asking = false;
  async function alone(work: () => Promise<Result>): Promise<Result> {
    if (!deps.allowed()) return fail(OFF);
    if (!deps.input) return fail(deps.why);
    if (asking) return fail(SHOWING);
    asking = true;
    try {
      return await work();
    } finally {
      asking = false;
    }
  }

  const edit = (id: unknown, work: (c: Computer) => Result): Result => {
    if (!deps.allowed()) return fail(OFF);
    const c = saved.computers.find((o) => o.id === id);
    return c ? work(c) : fail(UNKNOWN);
  };

  const desk: Desk = {
    status() {
      if (!deps.allowed()) return { state: "off" };
      const here = { name: cleanName(deps.name()), os: deps.os };
      if (!deps.input) return { state: "unavailable", reason: deps.why, here };
      return {
        state: "ready", here, on: saved.on, clipboard: saved.clipboard, canBeMain: deps.mainWhy === undefined,
        needsAccess: running && access === "needed",
        ...(trouble !== "" ? { trouble } : {}),
        ...(saved.main ? { main: { name: saved.main.name, os: saved.main.os, connected: toMain !== undefined, moving: entered } } : {}),
        computers: saved.computers.map((c) => ({
          id: c.id, name: c.name, os: c.os, at: { ...c.at }, swap: c.swap, connected: joined.has(c.id), able: joined.get(c.id)?.able === true, active: active === c.id,
        })),
      };
    },
    onChange(cb) { watchers.add(cb); return () => { watchers.delete(cb); }; },
    add: (asker) => alone(async () => {
      if (saved.main) return fail(HAS_MAIN);
      if (deps.mainWhy) return fail(deps.mainWhy);
      if (saved.computers.length >= MAX_COMPUTERS) return fail(FULL);
      const before = saved.computers.length;
      const code = newCode();
      const key = await keyOfCode(code);
      const wasOn = saved.on;
      const began = await begin();
      if (!began.ok) return began;
      let paired = () => {};
      const done = new Promise<void>((resolve) => { paired = resolve; });
      pairing = { key, tries: 0, done: paired };
      const timer = setTimeout(paired, CODE_MS);
      const at = (deps.addresses ?? addressesHere)();
      await deps.showCode({
        kind: "desk-code", title: "Type this code on the other computer", code: shownCode(code),
        note: `Open ${asker} in Lobby there and choose to join. It then follows this computer's mouse and keyboard.${at.length > 0 ? ` If it asks for an address: ${at.slice(0, 3).join(" or ")}.` : ""}`,
      }, done);
      clearTimeout(timer);
      pairing = undefined;
      if (saved.computers.length === before) {
        if (!wasOn) halt();
        changed();
        return fail(CANCELLED);
      }
      saved.on = true;
      save();
      return { ok: true };
    }),
    join: (asker) => alone(async () => {
      if (saved.computers.length > 0) return fail(HAS_COMPUTERS);
      if (saved.main) return fail(HAS_MAIN);
      let text = "", address = "", error = "";
      for (;;) {
        const answer = await deps.askJoin({ kind: "desk-join", title: "Join another computer", text, address, error,
          note: `On the computer with the mouse and keyboard, open ${asker} and choose to add a computer. Its mouse and keyboard can then control this one, and what you copy goes between them.` });
        if (answer === "cancel") return fail(CANCELLED);
        if (!deps.allowed()) return fail(OFF);
        text = answer.text;
        address = answer.name.trim();
        const code = readCode(text);
        if (code === undefined) { error = "The code is ten letters and numbers."; continue; }
        const typed = /^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?$/u.exec(address);
        if (address !== "" && !typed) { error = "The address looks like 192.168.1.20. Leave it empty to let Lobby look."; continue; }
        const key = await keyOfCode(code);
        const places = typed ? [{ address: typed[1], port: Number(typed[2] ?? deps.port) }] : await find("pairing", deps.port, 1500, deps.findTo);
        if (places.length === 0) { error = "Lobby found no computer showing a code on this network. Type the address shown under the code."; continue; }
        const main = await pairAt(places, key);
        if (!main) { error = "No computer took that code. Check it, and that the code still shows there."; continue; }
        halt();
        saved.main = main;
        saved.on = true;
        save();
        return begin();
      }
    }),
    async turn(on) {
      if (!on) {
        saved.on = false;
        halt();
        save();
        return { ok: true };
      }
      if (!deps.allowed()) return fail(OFF);
      if (!saved.main && saved.computers.length === 0) return fail(NOTHING_YET);
      const began = await begin();
      if (began.ok && !saved.on) { saved.on = true; save(); }
      return began;
    },
    place: (id, at) => edit(id, (c) => {
      if (!isPlace(at) || (at.x === 0 && at.y === 0)) return fail(NOT_VALID);
      const there = saved.computers.find((o) => o !== c && o.at.x === at.x && o.at.y === at.y);
      if (there) there.at = c.at;                              // they trade places
      c.at = { x: at.x, y: at.y };
      goHome();
      openSides();
      save();
      return { ok: true };
    }),
    change: (id, to) => edit(id, (c) => {
      const swap = typeof to === "object" && to !== null ? (to as { swap?: unknown }).swap : undefined;
      if (typeof swap !== "boolean") return fail(NOT_VALID);
      c.swap = swap;
      save();
      return { ok: true };
    }),
    remove: (id) => edit(id, (c) => {
      const link = joined.get(c.id)?.link;
      saved.computers = saved.computers.filter((o) => o !== c);
      link?.close();
      if (saved.computers.length === 0) { saved.on = false; halt(); }
      save();
      return { ok: true };
    }),
    leave() {
      if (!saved.main) return fail(UNKNOWN);
      halt();
      saved.main = undefined;
      saved.on = false;
      save();
      return { ok: true };
    },
    setClipboard(on) {
      if (!deps.allowed()) return fail(OFF);
      if (typeof on !== "boolean") return fail(NOT_VALID);
      saved.clipboard = on;
      save();
      return { ok: true };
    },
    allowedChanged() {
      if (!deps.allowed()) { if (running) halt(); }
      else if (saved.on) void begin();
      changed();
    },
    stop: halt,
  };

  async function pairAt(places: { address: string; port: number }[], key: Buffer): Promise<Main | undefined> {
    for (const p of places) {
      const link = await connect(p.address, p.port, "pair", key);
      if (!link) continue;
      const answer = await new Promise<Extract<Message, { t: "paired" }> | undefined>((resolve) => {
        const timer = setTimeout(() => resolve(undefined), 5000);
        link.onClose(() => { clearTimeout(timer); resolve(undefined); });
        link.onMessage((m) => { clearTimeout(timer); resolve(m.t === "paired" ? m : undefined); });
        link.send({ t: "pair", v: 1, name: cleanName(deps.name()), os: deps.os });
      });
      link.close();
      if (answer) return { id: answer.id, desk: answer.desk, key: answer.key, name: answer.name, os: answer.os, address: p.address, port: p.port };
    }
    return undefined;
  }

  return desk;
}
