import { resolve } from "node:path";
import { defineConfig } from "electron-vite";

export default defineConfig({
  main: {},
  preload: {
    build: {
      rolldownOptions: {
        input: {
          lobby: resolve(__dirname, "src/preload/lobby.ts"),
          settings: resolve(__dirname, "src/preload/settings.ts"),
          tasks: resolve(__dirname, "src/preload/tasks.ts"),
          transport: resolve(__dirname, "src/preload/transport.ts"),
          ask: resolve(__dirname, "src/preload/ask.ts"),
        },
      },
    },
  },
  renderer: {
    root: "src/renderer",
    build: {
      rolldownOptions: {
        input: {
          board: resolve(__dirname, "src/renderer/board/index.html"),
          settings: resolve(__dirname, "src/renderer/settings/index.html"),
          tasks: resolve(__dirname, "src/renderer/tasks/index.html"),
          transport: resolve(__dirname, "src/renderer/transport/index.html"),
          ask: resolve(__dirname, "src/renderer/ask/index.html"),
        },
      },
    },
  },
});
