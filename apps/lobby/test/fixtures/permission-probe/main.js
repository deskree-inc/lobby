// Asks for servers, which lobby.json declares, or for commands, which it does not, and writes what came back.
const out = document.querySelector(".out");
const ask = (names) => async () => { out.textContent = String(await window.lobby.permissions.request(names)); };
document.querySelector(".ask").addEventListener("click", ask(["servers"]));
document.querySelector(".undeclared").addEventListener("click", ask(["commands"]));
document.body.dataset.done = "yes";
