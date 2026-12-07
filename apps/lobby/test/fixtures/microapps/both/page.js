// Prints each sessions feed pushed to the page, one line per record, and counts the pushes. It never reads the feed
// itself, so anything shown came by push. Text only, never markup.
const line = (list, text) => {
  const li = document.createElement("li");
  li.textContent = text;
  list.append(li);
};

function draw(feed) {
  document.body.dataset.pushes = String(Number(document.body.dataset.pushes ?? 0) + 1);
  const list = document.querySelector(".feed");
  list.replaceChildren();
  line(list, "granted: " + feed.granted);
  for (const r of feed.records) line(list, r.key + " " + r.status);
}

window.lobby.sessions.onChange(draw);
