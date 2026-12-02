import { resolve } from "node:path";
import { defineConfig } from "vite";

// The `lobby` command-line tool: one ES module for Node alone, beside the app's build in out/ and never touching it.
export default defineConfig({
  build: {
    ssr: resolve(__dirname, "src/cli/lobby.ts"),
    outDir: "out/cli",
    target: "node22",
    rolldownOptions: {
      output: { format: "es", entryFileNames: "lobby.mjs" },
    },
  },
});
