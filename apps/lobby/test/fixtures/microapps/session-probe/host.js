// A shared counter: each { add, id } from anyone adds to it, and everyone is told the new count.
let count = 0;
window.applied = [];
// The eight-player measurement (Task 98): each { beat, at } is kept, and every 10 ms whatever was kept goes to everyone
// in one fast message, so host.js sends no more than 100 messages a second however many guests send.
let beats = [];
setInterval(() => {
  if (beats.length === 0) return;
  window.lobby.host.send("all", { beats }, { fast: true });
  beats = [];
}, 10);
window.lobby.host.onMessage((from, data) => {
  if (typeof data === "object" && data !== null && typeof data.beat === "number" && typeof data.at === "number") {
    beats.push({ from, beat: data.beat, at: data.at });
    return;
  }
  if (typeof data !== "object" || data === null || typeof data.add !== "number" || typeof data.id !== "number") return;
  count += data.add;
  window.applied.push({ from, id: data.id });
  window.lobby.host.send("all", { count });
});
