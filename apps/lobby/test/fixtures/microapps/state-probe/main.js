// On load, shows the note kept in its state on one line, then marks itself done. Text only, never markup.
const show = (text) => {
  document.querySelector(".note").textContent = text;
};

window.lobby.state.get("note").then(
  (value) => show(value === undefined ? "note: none" : "note: " + JSON.stringify(value)),
  (e) => show("note refused: " + e.message),
).finally(() => {
  document.body.dataset.done = "yes";
});
