// Runs in a srcdoc frame the intruder made inside its own widget, and tells the intruder what the library said.
const tell = (outcome) => parent.postMessage({ nested: outcome }, "*");
if (typeof window.lobby === "undefined") {
  tell("no library");
} else {
  window.lobby.sessions.read().then(
    (feed) => tell("answered granted=" + feed.granted),
    () => tell("refused"),
  );
}
