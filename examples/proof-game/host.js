// Glimmer Run's host.js: the one source of truth for a session, kept on the host's Mac. It holds the grid, the two
// players' tokens, the glimmers and the scores, decides who reaches a glimmer first, and tells everyone the result.
// Names and messages are other people's words: they are checked and passed on, never acted on.
const host = window.lobby.host;

const W = 14;
const H = 10;
const GLIMMERS = 5;
// The fewest milliseconds between two accepted steps of one player. The page sends at most one step every 100 ms;
// this leaves room for messages that arrive bunched together, and stops a page that sends far faster.
const STEP_GAP_MS = 40;
const STARTS = [{ x: 1, y: 1 }, { x: W - 2, y: H - 2 }];

const names = new Map(); // participant -> name
const seats = [null, null]; // the two players: { participant, x, y, score, lastStepAt }
let glimmers = []; // [{ x, y }]
let round = 1;
let lastTake = null; // { name, round }

const STEPS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

function nameOf(participant) {
  const name = names.get(participant);
  if (typeof name === "string" && name !== "") return name;
  return participant === 0 ? "Host" : `Player ${participant}`;
}

// The free cell closest to a start (the start may hold a glimmer or the other token).
function nearestFree(start) {
  let best = start;
  let bestDistance = Infinity;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const distance = Math.abs(x - start.x) + Math.abs(y - start.y);
      if (distance < bestDistance && !occupied(x, y)) {
        best = { x, y };
        bestDistance = distance;
      }
    }
  }
  return best;
}

function seatOf(participant) {
  return seats.findIndex((seat) => seat !== null && seat.participant === participant);
}

function occupied(x, y) {
  return seats.some((seat) => seat !== null && seat.x === x && seat.y === y) || glimmers.some((g) => g.x === x && g.y === y);
}

// Puts a participant in a free seat, if there is one; anyone past the second player watches.
function seat(participant) {
  if (seatOf(participant) !== -1) return;
  const free = seats.indexOf(null);
  if (free === -1) return;
  const { x, y } = nearestFree(STARTS[free]);
  seats[free] = { participant, x, y, score: 0, lastStepAt: 0 };
}

function unseat(participant) {
  const at = seatOf(participant);
  if (at === -1) return;
  seats[at] = null;
  // The longest-waiting watcher (the lowest participant number) takes the free seat.
  const waiting = [...names.keys()].filter((p) => seatOf(p) === -1).sort((a, b) => a - b);
  if (waiting.length > 0) seat(waiting[0]);
}

function scatter() {
  glimmers = [];
  let tries = 0;
  while (glimmers.length < GLIMMERS && tries < 1000) {
    tries += 1;
    const x = Math.floor(Math.random() * W);
    const y = Math.floor(Math.random() * H);
    if (!occupied(x, y)) glimmers.push({ x, y });
  }
}

function snapshot() {
  return {
    t: "state",
    w: W,
    h: H,
    round,
    glimmers: glimmers.map((g) => [g.x, g.y]),
    players: seats.flatMap((s, slot) => (s === null ? [] : [{ participant: s.participant, name: nameOf(s.participant), slot, x: s.x, y: s.y, score: s.score }])),
    watching: [...names.keys()].filter((p) => seatOf(p) === -1).map((p) => ({ participant: p, name: nameOf(p) })),
    lastTake,
  };
}

function tell(to) {
  host.send(to, snapshot());
}

function step(from, direction) {
  const at = seatOf(from);
  if (at === -1 || !Object.hasOwn(STEPS, direction)) return;
  const player = seats[at];
  const now = Date.now();
  if (now - player.lastStepAt < STEP_GAP_MS) return;
  const [dx, dy] = STEPS[direction];
  const x = player.x + dx;
  const y = player.y + dy;
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  // Tokens never share a cell: the other player blocks the way.
  if (seats.some((s) => s !== null && s !== player && s.x === x && s.y === y)) return;
  player.x = x;
  player.y = y;
  player.lastStepAt = now;
  // host.js hears one message at a time, so the first step onto a glimmer takes it.
  const taken = glimmers.findIndex((g) => g.x === x && g.y === y);
  if (taken !== -1) {
    glimmers.splice(taken, 1);
    player.score += 1;
    lastTake = { name: nameOf(from), round };
    if (glimmers.length === 0) {
      round += 1;
      scatter();
    }
  }
  tell("all");
}

function restart() {
  round = 1;
  lastTake = null;
  for (let slot = 0; slot < seats.length; slot += 1) {
    const s = seats[slot];
    if (s === null) continue;
    s.score = 0;
    s.x = STARTS[slot].x;
    s.y = STARTS[slot].y;
  }
  scatter();
  tell("all");
}

// The listeners come first, so host.js hears everyone from the start.
host.onJoin((person) => {
  if (typeof person?.participant !== "number") return;
  names.set(person.participant, typeof person.name === "string" ? person.name : "");
  seat(person.participant);
  tell("all");
});

host.onLeave((participant) => {
  names.delete(participant);
  unseat(participant);
  tell("all");
});

host.onMessage((from, data) => {
  if (typeof from !== "number" || typeof data !== "object" || data === null || Array.isArray(data)) return;
  // Someone not yet known (a message can arrive before people() answers): seat them now.
  if (!names.has(from)) {
    names.set(from, "");
    seat(from);
  }
  if (data.t === "ask") tell(from);
  else if (data.t === "step" && typeof data.direction === "string") step(from, data.direction);
  else if (data.t === "restart" && from === 0) restart();
});

// The host is always the first player.
names.set(0, "");
seat(0);
scatter();

// The people already here, the host among them.
host.people().then((people) => {
  for (const person of people) {
    if (typeof person?.participant !== "number") continue;
    names.set(person.participant, typeof person.name === "string" ? person.name : "");
    seat(person.participant);
  }
  tell("all");
});
