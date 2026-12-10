// Glimmer Run's page: opens a game or shows the one this person is in, draws the map, sends arrow-key steps to
// host.js and shows the scores. Names are other people's words, so every piece of text goes on the page as text.
import { askGame, forgetGame, getScores, lastGame, moveToken, onGame, sendStep } from "./client.js";

// The tools come first, before anything that waits, so they are registered even when the page is loaded unseen.
document.modelContext.registerTool({ name: "get_scores", execute: () => getScores() });
document.modelContext.registerTool({ name: "move_token", execute: (input) => moveToken(input) });

const shared = window.lobby.shared;
const statusLine = document.querySelector(".status");
const scores = document.querySelector(".scores");
const news = document.querySelector(".news");
const map = document.querySelector(".map");
const openButton = document.querySelector(".open");
const restartButton = document.querySelector(".restart");
const leaveButton = document.querySelector(".leave");
const problem = document.querySelector(".problem");
const watching = document.querySelector(".watching");

const CELL = 48;
const KEYS = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
// One step every 100 ms at most, however fast the key repeats: ten messages a second.
const STEP_EVERY_MS = 100;

let now; // this person's SharedNow, or undefined
let game = null; // the last game heard
const shown = new Map(); // participant -> { x, y } drawn, moving toward the game's position
let lastStepAt = 0;

function colour(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value === "" ? fallback : value;
}

function showSession(next) {
  // Just in a session, by opening it or joining it: ask host.js for the game.
  if (next !== undefined && now === undefined) askGame();
  now = next;
  openButton.hidden = now !== undefined;
  leaveButton.hidden = now === undefined;
  restartButton.hidden = now?.role !== "host";
  if (now === undefined) {
    statusLine.textContent = "Not in a game. Open one, then invite someone from Lobby.";
    game = null;
    forgetGame();
    shown.clear();
    showGame(null);
    return;
  }
  if (now.state === "reconnecting") statusLine.textContent = "Reconnecting.";
  else statusLine.textContent = now.role === "host" ? "You are hosting." : "You joined.";
}

function showGame(state) {
  game = state;
  if (state === null) {
    scores.replaceChildren();
    news.textContent = "";
    watching.textContent = "";
    draw();
    return;
  }
  scores.replaceChildren(...state.players.map((player) => {
    const item = document.createElement("li");
    item.className = `slot-${player.slot}${now !== undefined && player.participant === now.you ? " you" : ""}`;
    const mark = document.createElement("span");
    mark.className = "mark";
    mark.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.textContent = now !== undefined && player.participant === now.you ? `${player.name} (you)` : player.name;
    const points = document.createElement("span");
    points.className = "points";
    points.textContent = String(player.score);
    item.append(mark, name, points);
    return item;
  }));
  if (state.players.length < 2) news.textContent = "Waiting for a second player.";
  else if (state.lastTake !== null) news.textContent = `${state.lastTake.name} took a glimmer. Round ${state.round}.`;
  else news.textContent = `Round ${state.round}. ${state.glimmers.length} glimmers on the map.`;
  const names = state.watching.map((person) => person.name);
  watching.textContent = names.length === 0 ? "" : `Watching: ${names.join(", ")}`;
  for (const player of state.players) {
    if (!shown.has(player.participant)) shown.set(player.participant, { x: player.x, y: player.y });
  }
  for (const participant of shown.keys()) {
    if (!state.players.some((player) => player.participant === participant)) shown.delete(participant);
  }
}

function sizeMap() {
  const w = game?.w ?? 14;
  const h = game?.h ?? 10;
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round(w * CELL * ratio);
  const height = Math.round(h * CELL * ratio);
  if (map.width !== width) map.width = width;
  if (map.height !== height) map.height = height;
  return { w, h, ratio };
}

function glimmerPath(ctx, cx, cy, r) {
  // A four-pointed glint.
  ctx.beginPath();
  for (let i = 0; i < 8; i += 1) {
    const angle = (Math.PI / 4) * i - Math.PI / 2;
    const radius = i % 2 === 0 ? r : r * 0.32;
    ctx.lineTo(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
  }
  ctx.closePath();
}

function draw(time = 0) {
  const { w, h, ratio } = sizeMap();
  const ctx = map.getContext("2d");
  // The map's CSS colour, resolved by the browser, so the canvas always gets a colour it can parse.
  const text = getComputedStyle(map).color || "#222";
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w * CELL, h * CELL);

  // The ground: a soft checker of the text colour.
  ctx.fillStyle = text;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      ctx.globalAlpha = (x + y) % 2 === 0 ? 0.05 : 0.09;
      ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
    }
  }
  ctx.globalAlpha = 1;
  if (game === null) return;

  // The glimmers, pulsing gently.
  ctx.fillStyle = colour("--gr-glimmer", "#c9a227");
  const pulse = 1 + Math.sin(time / 300) * 0.08;
  for (const g of game.glimmers) {
    glimmerPath(ctx, (g.x + 0.5) * CELL, (g.y + 0.5) * CELL, CELL * 0.3 * pulse);
    ctx.fill();
  }

  // The tokens, each moved a part of the way toward where host.js last placed it.
  for (const player of game.players) {
    const at = shown.get(player.participant) ?? { x: player.x, y: player.y };
    at.x += (player.x - at.x) * 0.35;
    at.y += (player.y - at.y) * 0.35;
    shown.set(player.participant, at);
    const cx = (at.x + 0.5) * CELL;
    const cy = (at.y + 0.5) * CELL;
    ctx.fillStyle = colour(player.slot === 0 ? "--gr-a" : "--gr-b", "#888");
    ctx.beginPath();
    if (player.slot === 0) {
      ctx.arc(cx, cy, CELL * 0.34, 0, Math.PI * 2);
    } else {
      const r = CELL * 0.36;
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r, cy);
      ctx.lineTo(cx, cy + r);
      ctx.lineTo(cx - r, cy);
      ctx.closePath();
    }
    ctx.fill();
    if (now !== undefined && player.participant === now.you) {
      ctx.strokeStyle = text;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, CELL * 0.46, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}

function frame(time) {
  draw(time);
  requestAnimationFrame(frame);
}

document.addEventListener("keydown", (event) => {
  const direction = KEYS[event.key];
  if (direction === undefined || now === undefined) return;
  event.preventDefault();
  if (game === null || !game.players.some((player) => player.participant === now.you)) return;
  const at = performance.now();
  if (at - lastStepAt < STEP_EVERY_MS) return;
  lastStepAt = at;
  sendStep(direction).then((sent) => {
    if (!sent.ok) problem.textContent = sent.reason;
  });
});

map.addEventListener("click", () => map.focus());

openButton.addEventListener("click", async () => {
  problem.textContent = "";
  const opened = await shared.open();
  if (!opened.ok) problem.textContent = opened.reason;
  else map.focus();
});

restartButton.addEventListener("click", async () => {
  problem.textContent = "";
  const sent = await shared.send({ t: "restart" });
  if (!sent.ok) problem.textContent = sent.reason;
});

leaveButton.addEventListener("click", () => {
  problem.textContent = "";
  shared.leave();
});

onGame(showGame);
shared.onChange(showSession);
shared.current().then((current) => {
  showSession(current);
  if (lastGame() !== null) showGame(lastGame());
});
requestAnimationFrame(frame);
