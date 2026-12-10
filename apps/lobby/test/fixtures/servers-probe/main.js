// Starts and stops the first entry of the first project on the board, and writes what came back as JSON.
const out = document.querySelector(".out");
const show = (value) => { out.textContent = JSON.stringify(value); };
const first = async () => {
  const board = await window.lobby.servers.board();
  const place = board?.projects[0]?.places[0];
  return place ? { folder: place.folder, entry: place.servers[0] } : undefined;
};
document.querySelector(".start").addEventListener("click", async () => {
  const f = await first();
  show(f ? await window.lobby.servers.start(f.folder, f.entry.name) : "none");
});
document.querySelector(".stop").addEventListener("click", async () => {
  const f = await first();
  show(f?.entry.running ? await window.lobby.servers.stop(f.entry.running.pid) : "none");
});
document.body.dataset.done = "yes";
