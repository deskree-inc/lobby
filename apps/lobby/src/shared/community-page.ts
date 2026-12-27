// What the Community page works out from the list (ADR 0098): the groups its apps sit in, whether each is ready on this
// computer, what each can reach, and what a search finds. No page and no main process in it: the page draws what these
// give, and main tells it only the few facts in `Here`.
import type { PermissionName } from "../main/microapps/manifest";
import { isNewer } from "./version";

// ---- Groups: what a person wants to do, not what an app is made of. Fixed here, so a catalog can name one, never add one.

export const GROUPS = [
  { id: "think", name: "Think it through", line: "Decisions, documents and hard talks" },
  { id: "together", name: "Work together", line: "With your team, or across your computers" },
  { id: "agents", name: "Follow my agents", line: "What they did, what they cost, what they ask" },
  { id: "code", name: "Understand code", line: "For a project on this computer" },
  { id: "play", name: "Play", line: "Alone, or with friends in a shared session" },
] as const;
export type GroupId = (typeof GROUPS)[number]["id"];
export const isGroupId = (v: unknown): v is GroupId => GROUPS.some((g) => g.id === v);

export interface Shelf<T> { id: GroupId | "more"; name: string; line: string; apps: T[] }

// The groups with an app in them, in their fixed order, then the apps that name none.
export function groupsOf<T extends { group?: GroupId }>(apps: readonly T[]): Shelf<T>[] {
  const out: Shelf<T>[] = GROUPS.map((g) => ({ ...g, apps: apps.filter((a) => a.group === g.id) }));
  out.push({ id: "more", name: "More apps", line: "", apps: apps.filter((a) => a.group === undefined) });
  return out.filter((g) => g.apps.length > 0);
}

// ---- Ready on this computer

// What an app needs before it is any use. Lobby can look for the first three; the next three the person chooses once the
// app is open; anything else is the catalog's own words, which Lobby can't check.
export const NEED_KINDS = ["agent", "git", "gh", "project", "people", "computers"] as const;
export type NeedKind = (typeof NEED_KINDS)[number];
export type Need = NeedKind | { text: string };
export const isNeedKind = (v: unknown): v is NeedKind => (NEED_KINDS as readonly unknown[]).includes(v);

// All main says about this computer: Lobby's version and whether the programs are there. `agent` is the one chosen for
// Lobby's tasks, `anyAgent` that one or another Lobby works with. Which it is, any folder and whether gh is signed in
// are not said.
export interface Here { lobby: string; agent: boolean; anyAgent: boolean; git: boolean; gh: boolean }

export interface Check { state: "yes" | "no" | "later" | "unknown"; label: string; detail?: string }
export interface Readiness { ready: boolean; tooOld: boolean; steps: string[]; checks: Check[] }
interface Needy { needs: readonly Need[]; minLobby?: string; asks?: readonly Pick<Ask, "key">[] }

const LOOKED_FOR = {
  agent: { yes: "Your coding agent is here", no: "Needs a coding agent", detail: "Such as Claude Code. Settings › Agents lists the ones Lobby works with.", step: "a coding agent" },
  git: { yes: "Git is installed", no: "Needs Git", detail: "Install it from git-scm.com.", step: "Git" },
  gh: { yes: "GitHub’s gh tool is installed", no: "Needs GitHub’s gh tool", detail: "Install it from cli.github.com, then sign in to it once.", step: "GitHub’s gh tool" },
} as const;
const CHOSEN_LATER = {
  project: { label: "A project on this computer", detail: "You choose one when it opens." },
  people: { label: "Other people with Lobby", detail: "You invite them when it opens." },
  computers: { label: "A second computer with Lobby", detail: "You pair it when it opens." },
} as const;

export function readiness(app: Needy, here: Here): Readiness {
  const checks: Check[] = [];
  const steps: string[] = [];
  const tooOld = app.minLobby !== undefined && isNewer(app.minLobby, here.lobby);
  if (tooOld) {
    checks.push({ state: "no", label: `Needs Lobby ${app.minLobby}`, detail: `You have ${here.lobby}.` });
    steps.push(`Lobby ${app.minLobby}`);
  } else checks.push({ state: "yes", label: `Works with your Lobby, ${here.lobby}` });
  // In the fixed order, whatever the catalog's: what Lobby looked for, then its own words, then what is chosen later.
  for (const kind of ["agent", "git", "gh"] as const) {
    if (!app.needs.includes(kind)) continue;
    const w = LOOKED_FOR[kind];
    // An app that only follows sessions works with any agent; one that gives tasks needs the one chosen for them.
    const tasks = app.asks === undefined || app.asks.some((a) => a.key.startsWith("agent-"));
    if (kind === "agent" && !here.agent && here.anyAgent && tasks) {
      checks.push({ state: "no", label: "Choose your agent for Lobby’s tasks", detail: "The one chosen in Settings › Agents isn’t on this computer." });
      steps.push("choose your agent in Settings");
    } else if (kind === "agent" ? here.anyAgent : here[kind]) checks.push({ state: "yes", label: w.yes });
    else {
      checks.push({ state: "no", label: w.no, detail: w.detail });
      steps.push(w.step);
    }
  }
  for (const need of app.needs) {
    if (typeof need === "string") continue;
    checks.push({ state: "unknown", label: need.text, detail: "Lobby can’t check this one." });
    steps.push(need.text);
  }
  for (const kind of ["project", "people", "computers"] as const) {
    if (app.needs.includes(kind)) checks.push({ state: "later", ...CHOSEN_LATER[kind] });
  }
  return { ready: steps.length === 0, tooOld, steps, checks };
}

export function summaryOf(apps: readonly Needy[], here: Here): { ready: number; label: string; rest: string } {
  const each = apps.map((a) => readiness(a, here));
  const ready = each.filter((r) => r.ready).length;
  const left = each.length - ready;
  if (left === 0) return { ready, label: `All ${each.length} apps are ready on this computer`, rest: "" };
  const more = each.some((r) => r.steps.length > 1) ? "a little more" : "one more step";
  return { ready, label: `${ready} of ${each.length} apps ${ready === 1 ? "is" : "are"} ready on this computer`, rest: `${left} need${left === 1 ? "s" : ""} ${more}` };
}

// ---- What an app can reach

export type Weight = "normal" | "strong" | "strongest";
export interface Ask { key: string; label: string; text: string; weight: Weight }
export interface ReachPlace { id: "computer" | "agents" | "people" | "internet"; name: string; highest: boolean; asks: Ask[]; none: string }

// Typed by the manifest's own names, so a new permission doesn't compile until it is given a place.
const PLACE: Record<PermissionName, ReachPlace["id"]> = {
  sessions: "agents", "agent-read": "agents", "agent-act": "agents", "agent-projects": "agents", "outside-tools": "agents",
  "shared-sessions": "people", "peer-connections": "people",
  commands: "computer", servers: "computer", camera: "computer", microphone: "computer", screen: "computer", speech: "computer",
  desk: "computer", notifications: "computer", background: "computer",
};
const RISK: Record<Weight, number> = { strongest: 0, strong: 1, normal: 2 };

// Which of the four places a permission reaches. Another app's tools are shown as "Works with", so they are in none. One
// this doesn't know is put with this computer, so a new permission is never missing from the page.
function placeOf(key: string): ReachPlace["id"] | undefined {
  if (key.startsWith("uses:")) return undefined;
  if (key.startsWith("domain:")) return "internet";
  return Object.hasOwn(PLACE, key) ? PLACE[key as PermissionName] : "computer";
}

// The same four places for every app, in the same order, so two apps compare at a glance; in each, the riskiest first.
export function reachOf(asks: readonly Ask[]): ReachPlace[] {
  const runs = asks.some((a) => ["commands", "local", "servers", "agent-act"].includes(a.key));
  const place = (id: ReachPlace["id"], name: string, none = "Doesn’t ask for this."): ReachPlace => {
    const own = asks.filter((a) => placeOf(a.key) === id).sort((a, b) => RISK[a.weight] - RISK[b.weight]);
    return { id, name, asks: own, highest: own.some((a) => a.weight === "strongest"), none };
  };
  return [place("computer", "This computer"), place("agents", "Your agents"), place("people", "Other people"),
    // Only what the app says it names: what a program it runs sends is not Lobby's to know.
    place("internet", "The internet", `Names no outside address.${runs ? " What it runs can still go online." : ""}`)];
}

// What a card says under an app's name: the steps left, then its highest risk. Nothing about steps until Lobby has looked.
export interface Note { kind: "step" | "risk"; text: string }
const RISK_WORDS: Record<string, string> = { commands: "Runs programs", local: "Talks to programs on this computer" };
export function notesOf(app: Omit<Needy, "asks"> & { asks: readonly Ask[] }, here: Here | undefined): Note[] {
  const out: Note[] = [];
  const steps = here === undefined ? [] : readiness(app, here).steps;
  if (steps.length > 0) out.push({ kind: "step", text: `${steps.length === 1 ? "One step" : `${steps.length} steps`} left: ${steps.join(", ")}` });
  const worst = app.asks.find((a) => a.weight === "strongest");
  if (worst !== undefined) out.push({ kind: "risk", text: RISK_WORDS[worst.key] ?? worst.label });
  return out;
}

// ---- Search

interface Findable { name: string; line: string; search: string; description: string; about: string }

// Words that say nothing about which app is meant.
const SMALL = new Set(("a an the my me i we us our you your it its is are be do does did can could would like want need to for of on in at with and or "
  + "what which how where when who that this some something app apps help make let get "
  + "see show find use much many am was were been have has not no any all so if "
  + "whats hows wheres whens whos thats its im ive id ill lets dont doesnt didnt cant couldnt wont youre were theres isnt arent").split(" "));

const wordsOf = (text: string): string[] =>
  text.normalize("NFD").replace(/[\p{M}'’]/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== "");
// "agents" and "agent", "planning" and "plan": enough for a list this short.
const stem = (w: string): string => w.length > 5 && w.endsWith("ing") ? w.slice(0, -3).replace(/(.)\1$/, "$1") : w.length > 3 ? w.replace(/(?<!s)s$/, "") : w;

// A match in the name comes before one everywhere else.
const WEIGHTS = { name: 14, search: 6, line: 4, description: 2, about: 1 } as const;
// When no app has it all, what an app is for says more than its name.
const CLOSE_WEIGHTS = { name: 3, search: 6, line: 4, description: 1, about: 0 } as const;

// The apps that have every word of the query, best first; when none has, up to two that have some of it.
export function searchApps<T extends Findable>(apps: readonly T[], query: string): { found: T[]; close: T[] } {
  const fields = Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[];
  const texts = apps.map((app) => ({ app, words: fields.map((f) => [f, wordsOf(app[f])] as const) }));
  const raw = wordsOf(query);
  // The word the query ends in, while it may still be being typed: no space or full stop after it.
  const typing = /[\p{L}\p{N}'’]$/u.test(query) ? raw.at(-1) : undefined;
  // As typed or by its stem, so a word half typed finds what the whole one does. A finished word of one or two letters
  // is only itself.
  const anyLike = (list: readonly string[], w: string) => list.some((x) => (w.length > 2 ? x.startsWith(w) || stem(x).startsWith(stem(w)) : w === typing ? x.startsWith(w) : x === w));
  const asked = [...new Set(raw.filter((w) => !SMALL.has(w)))];
  const whole = look(asked);
  if (whole.found.length > 0 || typing === undefined || SMALL.has(typing)) return whole;
  // The word being typed is left out while no app has it with the rest, if it is too short to say or may become a small
  // word: what was found stays, instead of a "no app" that the next letter takes back.
  const unsaid = typing.length < (asked.length > 1 ? 3 : 2) || [...SMALL].some((s) => s.startsWith(typing));
  return unsaid ? look(asked.filter((w) => w !== typing)) : whole;

  function look(asked: string[]): { found: T[]; close: T[] } {
    if (asked.length === 0) return { found: [...apps], close: [] };
    const scored = texts.map(({ app, words }) => {
      let hits = 0, short = 0, score = 0, close = 0;
      for (const w of asked) {
        const has = words.filter(([, list]) => anyLike(list, w));
        if (has.length === 0) continue;
        hits++;
        if (has.some(([f]) => f !== "about")) short++;
        for (const [f] of has) {
          score += WEIGHTS[f];
          close += CLOSE_WEIGHTS[f];
        }
      }
      return { app, hits, short, score, close };
    });
    const all = scored.filter((s) => s.hits === asked.length).sort((a, b) => b.score - a.score);
    // Its long text says many things in passing: that alone counts only when nothing better does.
    const better = all.filter((s) => s.short === asked.length);
    const found = better.length > 0 ? better : all;
    if (found.length > 0) return { found: found.map((s) => s.app), close: [] };
    return { found: [], close: scored.filter((s) => s.close > 0).sort((a, b) => b.hits - a.hits || b.close - a.close).slice(0, 2).map((s) => s.app) };
  }
}

// ---- When no app does it: a request for the person's own agent

export const MAX_REQUEST = 1000;
const REQUEST = "Make me a Lobby app for this: ";
export const requestFor = (words: string): string => `${REQUEST}${words.trim().replace(/[.!?\s]+$/, "")}.`;

// What main puts on the clipboard: the person's words, a line of Lobby's own, and Lobby's guide. Undefined for anything
// that isn't a request.
export function requestWithGuide(words: unknown, guide: string): string | undefined {
  if (typeof words !== "string" || words.trim() === "" || words.length > REQUEST.length + MAX_REQUEST + 1) return undefined;
  return `${words.trim()}\n\nAsk me what you need to know first, then follow Lobby's guide below. When it's done, tell me the folder: I add the app to Lobby myself.\n\n${guide}`;
}
