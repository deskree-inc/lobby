import { resolve } from "node:path";
import { defineConfig } from "electron-vite";

export default defineConfig({
  main: {},
  preload: {
    build: {
      rolldownOptions: {
        input: { lobby: resolve(__dirname, "src/preload/lobby.ts") },
      },
    },
  },
  renderer: {
    root: "src/renderer/board",
    build: {
      rolldownOptions: {
        input: resolve(__dirname, "src/renderer/board/index.html"),
      },
    },
  },
});
