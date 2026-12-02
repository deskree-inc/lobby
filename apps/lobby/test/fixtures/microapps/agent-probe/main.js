// Starts a read-only agent task with a made-up prompt when the button is pressed, and shows each text event,
// the outcome and any refusal as one line each. Text only, never markup.
const line = (text) => {
  const li = document.createElement("li");
  li.textContent = text;
  document.querySelector(".log").append(li);
};

document.querySelector(".run").addEventListener("click", () => {
  window.lobby.agent.run({ prompt: "Say hello to the agent probe." }, (e) => {
    line(e.type === "text" ? "text: " + e.text : "done: " + e.outcome);
  }).then(
    (result) => line(result.ok ? "started" : "refused: " + result.reason),
    (e) => line("run failed: " + e.message),
  );
});

document.body.dataset.done = "yes";
