// Runs one command when the button is pressed, and shows its output and exit code, or the refusal, as one line
// each. Text only, never markup.
const line = (text) => {
  const li = document.createElement("li");
  li.textContent = text;
  document.querySelector(".log").append(li);
};

document.querySelector(".run").addEventListener("click", () => {
  window.lobby.commands.run(["/bin/echo", "hello from the command probe"]).then(
    (result) => {
      if (result.ok) {
        line("stdout: " + result.stdout.trim());
        line("code: " + result.code);
      } else {
        line("refused: " + result.reason);
      }
    },
    (e) => line("run failed: " + e.message),
  );
});

document.body.dataset.done = "yes";
