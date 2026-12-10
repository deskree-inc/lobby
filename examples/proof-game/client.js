// Glimmer Run's view of the game, shared by the page and the widget: it hears host.js, keeps the last game it was
// told, and answers the two tools. Every name in the game is other people's words: it is kept as data and put on a
// page only as text.
const shared = window.lobby.shared;

const DIRECTIONS = ["up", "down", "left", "right"];
const listeners = new Set();
let latest = null;

function isCell(value, w, h) {
  return Array.isArray(value) && value.length === 2 && Number.isInteger(value[0]) && Number.isInteger(value[1]) && value[0] >= 0 && value[1] >= 0 && value[0] < w && value[1] < h;
}

// A state message from host.js, checked field by field; anything else is null.
function readState(data) {
  if (typeof data !== "object" || data === null || data.t !== "state") return null;
  const { w, h } = data;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > 64 || h > 64) return null;
  if (!Array.isArray(data.glimmers) || !Array.isArray(data.players) || !Array.isArray(data.watching)) return null;
  const players = data.players
    .filter((p) => typeof p === "object" && p !== null && Number.isInteger(p.participant) && (p.slot === 0 || p.slot === 1) && isCell([p.x, p.y], w, h) && Number.isInteger(p.score))
    .map((p) => ({ participant: p.participant, name: typeof p.name === "string" ? p.name : "", slot: p.slot, x: p.x, y: p.y, score: p.score }));
  const watching = data.watching
    .filter((p) => typeof p === "object" && p !== null && Number.isInteger(p.participant))
    .map((p) => ({ participant: p.participant, name: typeof p.name === "string" ? p.name : "" }));
  const lastTake = typeof data.lastTake?.name === "string" && Number.isInteger(data.lastTake?.round) ? { name: data.lastTake.name, round: data.lastTake.round } : null;
  return {
    w,
    h,
    round: Number.isInteger(data.round) ? data.round : 1,
    glimmers: data.glimmers.filter((g) => isCell(g, w, h)).map(([x, y]) => ({ x, y })),
    players,
    watching,
    lastTake,
  };
}

shared.onMessage((data) => {
  const state = readState(data);
  if (state === null) return;
  latest = state;
  for (const listener of listeners) listener(state);
});

/** Calls cb with each game host.js tells this person; the function it returns stops the calls. */
export function onGame(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** The last game heard, or null. */
export function lastGame() {
  return latest;
}

/** Forgets the game, once the session ends. */
export function forgetGame() {
  latest = null;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Asks host.js for the game and resolves to the next one heard, or to null after timeoutMs. */
export function askGame(timeoutMs = 3000) {
  return new Promise((resolve) => {
    const stop = onGame((state) => {
      stop();
      clearTimeout(timer);
      resolve(state);
    });
    const timer = setTimeout(() => {
      stop();
      resolve(null);
    }, timeoutMs);
    shared.send({ t: "ask" }).then((sent) => {
      if (sent.ok) return;
      stop();
      clearTimeout(timer);
      resolve(null);
    }, () => {
      stop();
      clearTimeout(timer);
      resolve(null);
    });
  });
}

/** Sends one step of this person's token to host.js. */
export function sendStep(direction) {
  return shared.send({ t: "step", direction });
}

// The game as a tool gives it back: plain JSON, each player marked when it is this person.
function describe(now, state) {
  if (state === null) return { inSession: true, gameHeard: false, reason: "The game's host did not answer in time." };
  const mine = state.players.find((p) => p.participant === now.you);
  return {
    inSession: true,
    gameHeard: true,
    youArePlaying: mine !== undefined,
    round: state.round,
    grid: { width: state.w, height: state.h },
    glimmersLeft: state.glimmers.length,
    players: state.players.map((p) => ({ name: p.name, score: p.score, x: p.x, y: p.y, isYou: p.participant === now.you })),
    watching: state.watching.length,
  };
}

const NOT_IN_SESSION = { inSession: false, reason: "This person is not in a Glimmer Run session. They open one, or join one with an invitation, in Lobby." };

/** The get_scores tool. */
export async function getScores() {
  const now = await shared.current();
  if (now === undefined) return NOT_IN_SESSION;
  return describe(now, latest ?? (await askGame()));
}

/** The move_token tool. */
export async function moveToken({ direction, steps }) {
  if (!DIRECTIONS.includes(direction)) return { stepsSent: 0, reason: "The direction must be up, down, left or right." };
  const count = Number.isInteger(steps) ? Math.min(10, Math.max(1, steps)) : 1;
  const now = await shared.current();
  if (now === undefined) return { stepsSent: 0, ...NOT_IN_SESSION };
  const before = latest ?? (await askGame());
  if (before !== null && !before.players.some((p) => p.participant === now.you)) {
    return { stepsSent: 0, ...describe(now, before), reason: "This person is watching: two others are playing." };
  }
  for (let i = 0; i < count; i += 1) {
    const sent = await sendStep(direction);
    if (!sent.ok) return { stepsSent: i, ...describe(now, latest), reason: sent.reason };
    // Paced like a held arrow key, so host.js accepts every step.
    await wait(110);
  }
  // A step into the edge or the other token is not taken: the position afterwards says where the token is.
  return { stepsSent: count, ...describe(now, await askGame()) };
}
