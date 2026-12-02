// Shows the microapp's name, read from its own lobby.json and put on the page as text.
const { name } = await (await fetch("lobby.json")).json();
document.querySelector(".name").textContent = name;
