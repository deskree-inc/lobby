// The microapp's page: lists the notes kept in its state, adds one from the field or through the tool add_note,
// and asks the agent to summarise them. Every piece of text goes on the page as text, never as markup.

// The tool comes first, so it is registered even when reading the notes fails (as in `lobby check --tools`).
document.modelContext.registerTool({ name: "add_note", execute: ({ text }) => addNote(text) });

const PROMPT = "Summarise these notes in a few sentences.";
const list = document.querySelector(".notes");
const field = document.querySelector("#note");
const problem = document.querySelector(".problem");
const summarise = document.querySelector(".summarise");
const summary = document.querySelector(".summary");

// The notes saved under "notes"; anything that is not a list of strings counts as none.
async function readNotes() {
  const value = await window.lobby.state.get("notes");
  return Array.isArray(value) && value.every((note) => typeof note === "string") ? value : [];
}

function show(notes) {
  list.replaceChildren(...notes.map((note) => {
    const item = document.createElement("li");
    item.textContent = note;
    return item;
  }));
}

// One addition at a time, each reading the notes afresh: the widget may have added one since this page loaded.
let adding = Promise.resolve();
function addNote(text) {
  const added = adding.then(async () => {
    const notes = [...(await readNotes()), text];
    await window.lobby.state.set("notes", notes);
    show(notes);
    return { count: notes.length };
  });
  adding = added.catch(() => undefined);
  return added;
}

document.querySelector(".add").addEventListener("click", () => {
  const text = field.value;
  if (text === "") return;
  problem.textContent = "";
  addNote(text).then(() => {
    field.value = "";
  }, (e) => {
    problem.textContent = e.message;
  });
});

summarise.addEventListener("click", async () => {
  summarise.disabled = true;
  summary.textContent = "";
  try {
    const notes = await readNotes();
    if (notes.length === 0) {
      summary.textContent = "There are no notes to summarise.";
      summarise.disabled = false;
      return;
    }
    // No mode, so the task is read-only and may be given the notes as data.
    const started = await window.lobby.agent.run({ prompt: PROMPT, data: notes.join("\n") }, (e) => {
      if (e.type === "text") {
        summary.textContent += e.text;
        return;
      }
      if (e.outcome !== "completed") summary.textContent = e.reason ?? "The summary did not finish.";
      summarise.disabled = false;
    });
    if (!started.ok) {
      summary.textContent = started.reason;
      summarise.disabled = false;
    }
  } catch (e) {
    summary.textContent = e.message;
    summarise.disabled = false;
  }
});

fetch("lobby.json").then((response) => response.json()).then(({ name }) => {
  document.querySelector(".name").textContent = name;
});
readNotes().then(show, () => show([]));
