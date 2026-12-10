// The calls Lobby's own pages use for shared sessions (stage 4 Task 93): the settings view's, each registered for the
// settings caller alone with the view's own check, and the board's, each for the board caller alone. No answer holds
// the access key, the session's key, its id, the relay's full address or an invitation: copyInvitation writes the
// clipboard here, in the main process, and gives the page nothing back. Every argument's type is checked before a
// service is asked, every invitation is read before it reaches join, and a service that throws reaches the page as
// Lobby's words. The names in an answer are other people's words, passed on as plain strings.
import { randomBytes } from "node:crypto";
import {
  BOARD_SESSION, BOARD_SESSION_COPY_INVITATION, BOARD_SESSION_LEAVE, BOARD_SESSION_REMOVE, SETTINGS_SESSIONS_CHECK_RELAY,
  SETTINGS_SESSIONS_COPY_INVITATION, SETTINGS_SESSIONS_JOIN, SETTINGS_SESSIONS_JOIN_PENDING, SETTINGS_SESSIONS_LEAVE, SETTINGS_SESSIONS_LIST, SETTINGS_SESSIONS_PENDING_INVITATION,
  SETTINGS_SESSIONS_READ_INVITATION, SETTINGS_SESSIONS_REMOVE, SETTINGS_SESSIONS_SET_SETTINGS, SETTINGS_SESSIONS_SETTINGS,
} from "../../shared/ipc";
import type { InvitationRead, SharedSession, SharedSessionEntry, SharedSessionSettings } from "../../shared/types";
import { handleFor, type Caller, type CallerCheck } from "../host/callers";
import type { Importer, Staged } from "../microapps/importer";
import { readInvitation, type Invitation } from "../sessions/invitation";
import { checkRelay, RELAY_CHECK_TIMEOUT_MS, type RelayCheck } from "../sessions/relay-check";
import type { Socket } from "../sessions/relay-client";
import type { Person, Sessions } from "../sessions/service";
import type { SessionSettings } from "../sessions/settings";
import type { JoinStep } from "../sessions/transfer";

export type JoinAnswer = { ok: true } | { review: Staged } | { ok: false; reason: string };
// The invitation a lobby: link brought, as readInvitation gives it, with a token Lobby made for that one link and that says
// nothing of it (Task 101): joinPending joins the pending invitation only while it is still the one this token names.
export type PendingInvitationRead = (Extract<InvitationRead, { ok: true }> & { token: string }) | Extract<InvitationRead, { ok: false }>;
// joinPending's answer when the pending invitation is no longer the one the page was shown: what it says now, to show first.
export type JoinPendingAnswer = JoinAnswer | { ok: false; reason: string; pending: PendingInvitationRead | undefined };
export interface SessionChannelDeps {
  check: CallerCheck; sessions: Sessions; settings: SessionSettings;
  prepare(invitation: Invitation): Promise<JoinStep>;
  digestOf(id: string): Promise<string>;
  installed(): string[];
  clipboard: { writeText(text: string): void };
  allowLoopback: boolean;
  pending(): string | undefined;                  // the invitation a lobby: link brought (Task 108), if any
  clearPending(): void;                           // forgets it, once joinPending has joined it (Task 101)
  connect(url: string): Socket;                   // the bounded socket a session uses, for the relay's check (Task 115)
}

// Fixed words: none names an argument, an invitation or an error.
const NOT_VALID = "That call was not given what it needs.";
const FAILED = "Lobby could not do that. Try again.";
const NOT_IN_SESSION = "That microapp is not in a session.";
const NOT_HOST = "Only the session's host can copy its invitation.";
const NO_RELAY = "Set a relay in settings first.";
const NO_PENDING = "No invitation from a link is waiting. Paste one instead.";
const LINK_CHANGED = "Another invitation came from a link. Check what it says now, then press Join again.";
const PATCH_KEYS: readonly string[] = ["relay", "accessKey", "relayOnly", "discovery", "name"];

const isString = (value: unknown): value is string => typeof value === "string";
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function valid(ok: boolean): void {
  if (!ok) throw new Error(NOT_VALID);
}

// A service, asked: anything it throws becomes Lobby's words.
async function ask<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch {
    throw new Error(FAILED);
  }
}

// Each patch key is one SessionSettings.set takes, with a value of its type.
function isPatch(patch: unknown): patch is Parameters<SessionSettings["set"]>[0] {
  return isPlainObject(patch) && Object.entries(patch).every(([key, value]) =>
    PATCH_KEYS.includes(key) && (key === "relayOnly" ? typeof value === "boolean" : isString(value)));
}

const personOf = (p: Person) => ({ participant: p.participant, name: p.name });
const sawAddressNotice = (opts: unknown) =>
  isPlainObject(opts) && Object.keys(opts).length === 1 && Object.hasOwn(opts, "sawAddressNotice") && opts.sawAddressNotice === true;

// The calls both pages share, built once over the same deps.
function callsOf(deps: Omit<SessionChannelDeps, "check">) {
  const { sessions, clipboard } = deps;
  const sessionOf = async (microapp: unknown) => {
    valid(isString(microapp));
    return ask(() => sessions.of(microapp as string));
  };
  return {
    async session(microapp: unknown): Promise<SharedSession | undefined> {
      const now = await sessionOf(microapp);
      return now === undefined ? undefined : { role: now.role, state: now.state, people: now.people.map(personOf) };
    },
    // The invitation goes from the service to the clipboard and nowhere else.
    async copyInvitation(microapp: unknown): Promise<void> {
      const now = await sessionOf(microapp);
      if (now === undefined) throw new Error(NOT_IN_SESSION);
      const text = await ask(() => sessions.invitation(now.session));
      if (text === undefined) throw new Error(NOT_HOST);
      await ask(() => clipboard.writeText(text));
    },
    async remove(microapp: unknown, participant: unknown): Promise<void> {
      valid(Number.isInteger(participant) && (participant as number) >= 0);
      const now = await sessionOf(microapp);
      if (now === undefined) throw new Error(NOT_IN_SESSION);
      await ask(() => sessions.remove(now.session, participant as number));
    },
    async leave(microapp: unknown): Promise<void> {
      valid(isString(microapp));
      await ask(() => sessions.leave(microapp as string));
    },
  };
}

function registerAll(kind: Caller["kind"], check: CallerCheck, calls: Record<string, (...args: unknown[]) => unknown>): string[] {
  for (const [channel, fn] of Object.entries(calls)) handleFor(kind, channel, check, (_caller, ...args) => fn(...args));
  return Object.keys(calls);
}

export function registerSessionChannels(deps: SessionChannelDeps): string[] {
  const { check, sessions, settings, prepare, digestOf, installed, allowLoopback, pending, clearPending, connect } = deps;
  const shared = callsOf(deps);
  // The pending invitation's token: random, made once for each pending text, so it says nothing of the invitation. A new
  // link gets a new one.
  let marked: { text: string; token: string } | undefined;
  const tokenFor = (text: string): string => {
    if (marked?.text !== text) marked = { text, token: randomBytes(16).toString("hex") };
    return marked.token;
  };
  const pendingSummary = async (text: string): Promise<PendingInvitationRead> => {
    const read = await summaryOf(text);
    return read.ok ? { ...read, token: tokenFor(text) } : read;
  };
  // The microapp's id and name, the relay's host and whether the person has it at that version: never the key, the
  // session's id, the relay's full address or the text.
  const summaryOf = async (text: string): Promise<InvitationRead> => {
    const read = readInvitation(text, { allowLoopback });
    if (!read.ok) return { ok: false, reason: read.reason };
    const { id, name, digest } = read.invitation.microapp;
    let have = false;
    if (installed().includes(id)) {
      try {
        have = (await digestOf(id)) === digest;
      } catch {
        have = false;
      }
    }
    return { ok: true, microapp: { id, name }, relayHost: new URL(read.invitation.relay).host, have };
  };
  // The session's id is not given back; a microapp the person lacks goes to the normal review and joins nothing. The
  // address notice counts as seen only when opts is exactly { sawAddressNotice: true }.
  const joinWith = async (text: string, name: string, opts: unknown): Promise<JoinAnswer> => {
    const read = readInvitation(text, { allowLoopback });
    if (!read.ok) return { ok: false, reason: read.reason };
    const step = await ask(() => prepare(read.invitation));
    if (step.step === "review") return { review: step.staged };
    if (step.step === "refused") return { ok: false, reason: step.reason };
    const joined = await ask(() => sessions.join(read.invitation, name, { sawAddressNotice: sawAddressNotice(opts) }));
    return joined.ok ? { ok: true } : { ok: false, reason: joined.reason };
  };
  return registerAll("settings", check, {
    [SETTINGS_SESSIONS_SETTINGS]: (): Promise<SharedSessionSettings> => ask(() => ({
      relay: settings.relay(), ownRelay: settings.ownRelay(), accessKeySet: settings.accessKey() !== undefined, relayOnly: settings.relayOnly(),
      discovery: settings.discovery(), name: settings.name(),
    })),
    [SETTINGS_SESSIONS_SET_SETTINGS]: async (patch) => {
      valid(isPatch(patch));
      const answer = await ask(() => settings.set(patch as Parameters<SessionSettings["set"]>[0]));
      return answer.ok ? { ok: true } : { ok: false, reason: answer.reason };
    },
    [SETTINGS_SESSIONS_READ_INVITATION]: async (text): Promise<InvitationRead> => {
      valid(isString(text));
      return summaryOf(text as string);
    },
    // The invitation a link brought, as the same summary with its token, or nothing; reading it leaves it pending for the
    // join step.
    [SETTINGS_SESSIONS_PENDING_INVITATION]: async (): Promise<PendingInvitationRead | undefined> => {
      const text = await ask(() => pending());
      return text === undefined ? undefined : pendingSummary(text);
    },
    [SETTINGS_SESSIONS_JOIN]: async (text, name, opts): Promise<JoinAnswer> => {
      valid(isString(text) && isString(name));
      return joinWith(text as string, name as string, opts);
    },
    // The invitation a link brought, joined as join joins pasted text: its text stays in the main process, so a page never
    // holds it. Only the invitation the page was shown is joined: when another link has replaced it since, nothing is asked
    // and the page is given what the new one says. Once joined it is no longer pending.
    [SETTINGS_SESSIONS_JOIN_PENDING]: async (name, token, opts): Promise<JoinPendingAnswer> => {
      valid(isString(name) && isString(token));
      const text = await ask(() => pending());
      if (text === undefined) return { ok: false, reason: NO_PENDING };
      if (tokenFor(text) !== token) return { ok: false, reason: LINK_CHANGED, pending: await pendingSummary(text) };
      const answer = await joinWith(text, name as string, opts);
      // Cleared only while it is still the one joined: a link that came during the join stays pending.
      if ("ok" in answer && answer.ok && pending() === text) clearPending();
      return answer;
    },
    [SETTINGS_SESSIONS_LIST]: (): Promise<SharedSessionEntry[]> => ask(() => installed().flatMap((microapp) => {
      const now = sessions.of(microapp);
      return now === undefined ? [] : [{ microapp, role: now.role, state: now.state, people: now.people.map(personOf), path: now.path }];
    })),
    [SETTINGS_SESSIONS_COPY_INVITATION]: shared.copyInvitation,
    [SETTINGS_SESSIONS_REMOVE]: shared.remove,
    [SETTINGS_SESSIONS_LEAVE]: shared.leave,
    // The relay's check, on the person's click only: with nothing saved it checks the main relay, and with no relay in
    // effect it connects nothing.
    [SETTINGS_SESSIONS_CHECK_RELAY]: async (): Promise<RelayCheck> => {
      const address = await ask(() => settings.relay());
      if (address === undefined) return { reachable: false, reason: NO_RELAY, at: new Date(Date.now()).toISOString() };
      return checkRelay({
        address, connect, now: Date.now, timeoutMs: RELAY_CHECK_TIMEOUT_MS,
        setTimer: (ms, cb) => {
          const t = setTimeout(cb, ms);
          return () => clearTimeout(t);
        },
      });
    },
  });
}

export function registerBoardSessionChannels(deps: SessionChannelDeps): string[] {
  const shared = callsOf(deps);
  return registerAll("board", deps.check, {
    [BOARD_SESSION]: shared.session,
    [BOARD_SESSION_COPY_INVITATION]: shared.copyInvitation,
    [BOARD_SESSION_REMOVE]: shared.remove,
    [BOARD_SESSION_LEAVE]: shared.leave,
  });
}

// A removal ends the microapp's session; registered before every other listener, so it runs first.
export function endSessionsOnRemove(importer: Pick<Importer, "onRemove">, sessions: Pick<Sessions, "leave">): () => void {
  return importer.onRemove((id) => sessions.leave(id));
}
