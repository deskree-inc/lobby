// What an app being tried is answered (ADR 0104). It has the same window.lobby as an added app with every switch off:
// what it saves is kept in memory until its window closes, and nothing else it asks for reaches a file, an agent, a
// program, a person or the network. These answers stand in for the library's own (main/host/library.ts), which would
// refuse the page: it is nobody Lobby knows. One is given for every channel the preload has, and a test holds it to that.
import { isJson } from "../host/library";
import type { Microapp } from "../microapps/manifest";

export type Answer = (...args: unknown[]) => unknown;

export const OFF = "Switched off while you try the app.";
const KEY = /^[A-Za-z0-9_.:-]{1,128}$/;
const MAX_STATE = 5 * 1024 * 1024;
const BAD_KEY = { ok: false, reason: "The key is not valid." } as const;

export function trialAnswers(app: Microapp): Record<string, Answer> {
  const state = new Map<string, string>();
  const off = () => ({ ok: false, reason: OFF });
  const no = () => false;
  const nothing = () => undefined;
  const keyed = (work: (key: string, value: unknown) => unknown): Answer => (key, value) =>
    (typeof key === "string" && KEY.test(key) ? work(key, value) : BAD_KEY);
  const answers: Record<string, Answer> = {
    "lobby:surface": () => (app.page === undefined ? "widget" : "page"),
    "lobby:state-get": keyed((key) => {
      const text = state.get(key);
      return { ok: true, value: text === undefined ? undefined : JSON.parse(text) as unknown };
    }),
    "lobby:state-set": keyed((key, value) => {
      if (!isJson(value)) return { ok: false, reason: "The value is not JSON." };
      const text = JSON.stringify(value);
      const size = [...state].reduce((n, [k, v]) => (k === key ? n : n + k.length + v.length), key.length + text.length);
      if (size > MAX_STATE) return { ok: false, reason: "The state would pass its size limit." };
      state.set(key, text);
      return { ok: true, value: null };
    }),
    "lobby:state-remove": keyed((key) => {
      state.delete(key);
      return { ok: true, value: null };
    }),
    "lobby:state-keys": () => ({ ok: true, value: [...state.keys()] }),
    "lobby:tool-register": (name) => ({ ok: (app.tools ?? []).some((t) => t.name === name) }),
    "lobby:folders-list": () => ({ ok: true, value: (app.folders ?? []).map((f, index) => ({ index, purpose: f.purpose, write: f.write, ready: false, name: null })) }),
    "lobby:sessions-read": () => ({ granted: false, records: [], harnesses: [] }),
    "lobby:sessions-projects": () => [],
    "lobby:choose-folder": () => null,
    "lobby:servers-board": () => null,
    "lobby:host-people": () => [],
    "lobby:host-project": () => null,
    "lobby:desk-status": () => ({ state: "off" }),
    "lobby:speech-status": () => ({ state: "off" }),
    "lobby:speech-voice-status": () => ({ state: "off" }),
    // Its answer when switched off is a word the servers' own page shows, not a sentence.
    "lobby:servers-start": () => ({ ok: false, reason: "off" }),
  };
  for (const name of ["copy-resume", "open-page", "show-folder", "open-link", "permissions-request", "servers-stop", "servers-stop-all"]) answers[`lobby:${name}`] = no;
  for (const name of ["open-settings", "tool-unregister", "tool-reply", "agent-end", "agent-cancel", "speech-audio", "speech-close", "speech-hush",
    "shared-current", "shared-leave", "host-started", "host-remove", "host-end"]) answers[`lobby:${name}`] = nothing;
  for (const name of ["agent-run", "agent-follow-up", "commands-run", "local-fetch", "notify", "preview-open", "events-publish", "tool-call",
    "folders-pick", "folders-entries", "folders-read", "folders-write", "folders-trash", "folders-move",
    "speech-prepare", "speech-open", "speech-terms", "speech-voice-prepare", "speech-say",
    "desk-add", "desk-join", "desk-turn", "desk-place", "desk-change", "desk-remove", "desk-leave", "desk-clipboard", "desk-access",
    "shared-open", "shared-send", "shared-copy-invitation", "shared-join", "host-send"]) answers[`lobby:${name}`] = off;
  return answers;
}
