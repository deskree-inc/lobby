// Lobby's side of experiment 2. Runs as a sandboxed preload in the page's frame,
// supplies document.modelContext in the page's own world, keeps the registry here
// in the isolated world, and lists and runs tools when the host asks over IPC.
const { contextBridge, ipcRenderer } = require("electron");

const tools = new Map();

function register(name, description, inputSchema, execute) {
  tools.set(name, { name, description, inputSchema, execute });
}

const ready = { modelContextInDocumentBefore: null, installError: null };
try {
  ready.modelContextInDocumentBefore = contextBridge.executeInMainWorld({
    func: () => "modelContext" in document,
  });
  contextBridge.executeInMainWorld({
    func: (register) => {
      const modelContext = {
        registerTool(tool) {
          register(tool.name, tool.description, tool.inputSchema, tool.execute);
        },
      };
      Object.defineProperty(document, "modelContext", { value: modelContext, configurable: true });
    },
    args: [register],
  });
} catch (error) {
  ready.installError = `${error.name}: ${error.message}`;
}
ipcRenderer.send("lobby:shim-ready", ready);

ipcRenderer.on("lobby:list-tools", (_event, id) => {
  const list = [...tools.values()].map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  ipcRenderer.send("lobby:reply", id, { ok: true, value: list });
});

ipcRenderer.on("lobby:invoke-tool", async (_event, id, name, input) => {
  try {
    const tool = tools.get(name);
    if (!tool) throw new Error(`no tool named ${name}`);
    ipcRenderer.send("lobby:reply", id, { ok: true, value: await tool.execute(input) });
  } catch (error) {
    ipcRenderer.send("lobby:reply", id, { ok: false, error: `${error.name}: ${error.message}` });
  }
});
