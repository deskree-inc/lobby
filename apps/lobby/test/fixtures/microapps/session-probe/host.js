// A shared counter: each { add, id } from anyone adds to it, and everyone is told the new count.
let count = 0;
window.applied = [];
window.lobby.host.onMessage((from, data) => {
  if (typeof data !== "object" || data === null || typeof data.add !== "number" || typeof data.id !== "number") return;
  count += data.add;
  window.applied.push({ from, id: data.id });
  window.lobby.host.send("all", { count });
});
