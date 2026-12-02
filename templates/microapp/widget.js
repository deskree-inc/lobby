// The microapp's widget: shows how many notes are kept in its state, and serves the tool add_note while the page
// is closed. The count goes on the widget as text.

// The tool comes first, so it is registered even when reading the notes fails (as in `lobby check --tools`).
document.modelContext.registerTool({ name: "add_note", execute: ({ text }) => addNote(text) });

const count = document.querySelector(".count");

// The notes saved under "notes"; anything that is not a list of strings counts as none.
async function readNotes() {
  const value = await window.lobby.state.get("notes");
  return Array.isArray(value) && value.every((note) => typeof note === "string") ? value : [];
}

function show(notes) {
  count.textContent = notes.length === 1 ? "1 note" : `${notes.length} notes`;
}

// One addition at a time, each reading the notes afresh: the page may have added one since this widget loaded.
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

readNotes().then(show, () => undefined);
