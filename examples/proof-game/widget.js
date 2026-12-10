// Glimmer Run's widget: the scores at a glance, and a button that opens the map. It serves the two tools too, so an
// agent's call reaches it while the page is closed. Names are other people's words and go on as text.
import { askGame, forgetGame, getScores, lastGame, moveToken, onGame } from "./client.js";

// The tools come first, before anything that waits.
document.modelContext.registerTool({ name: "get_scores", execute: () => getScores() });
document.modelContext.registerTool({ name: "move_token", execute: (input) => moveToken(input) });

const shared = window.lobby.shared;
const scores = document.querySelector(".scores");
const line = document.querySelector(".line");
const go = document.querySelector(".go");

let now;

function showGame(state) {
  if (now === undefined || state === null) {
    scores.replaceChildren();
    return;
  }
  scores.replaceChildren(...state.players.map((player) => {
    const item = document.createElement("li");
    item.className = `slot-${player.slot}`;
    const mark = document.createElement("span");
    mark.className = "mark";
    mark.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = player.participant === now.you ? `${player.name} (you)` : player.name;
    const points = document.createElement("span");
    points.className = "points";
    points.textContent = String(player.score);
    item.append(mark, name, points);
    return item;
  }));
  line.textContent = state.players.length < 2 ? "Waiting for a second player." : `${state.glimmers.length} glimmers left.`;
}

function showSession(next) {
  if (next !== undefined && now === undefined) askGame();
  now = next;
  if (now === undefined) {
    forgetGame();
    line.textContent = "No game open.";
    showGame(null);
    return;
  }
  if (now.state === "reconnecting") line.textContent = "Reconnecting.";
  showGame(lastGame());
}

function refresh() {
  shared.current().then((current) => {
    showSession(current);
    if (current !== undefined) askGame();
  });
}

go.addEventListener("click", async () => {
  const opened = await window.lobby.openPage();
  if (!opened) line.textContent = "The map could not open.";
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refresh();
});

onGame(showGame);
shared.onChange(showSession);
refresh();
