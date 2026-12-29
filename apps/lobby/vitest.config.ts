import { configDefaults, defineConfig } from "vitest/config";

// Test files that run POSIX programs Lobby itself does not run on Windows (ADR 0070): stand-in harnesses written as
// executable .mjs scripts (Windows starts only a .exe), sh and bash scripts, ps and lsof. They run on macOS and Linux.
const POSIX_ONLY = [
  "src/main/connectors/claude-code.test.ts",   // fake-claude.mjs as the claude program
  "src/main/connectors/acp.test.ts",           // fake-acp-agent.mjs as the agent program
  "src/main/connector/agent.test.ts",          // the bash bridge; bridge-program.test.ts covers Windows
  "src/main/connector/installer.test.ts",      // claude-mcp.mjs as the claude program
  "src/main/connector/microapp-tools.test.ts",
  "src/main/connector/draft-tool.test.ts",
  "src/main/servers/start.test.ts",            // the Servers service is off on Windows
  "src/main/servers/scan.test.ts",
  "src/main/host/run-command.test.ts",         // commands are executable scripts; run-command-windows.test.ts covers Windows
  "src/main/tasks/service.test.ts",            // fake-claude.mjs
  "src/main/microapps/agent-gate.test.ts",
  "src/main/microapps/agent.test.ts",
  "src/main/microapps/git.test.ts",
  "src/main/microapps/drafts.test.ts",         // fake-claude.mjs
  "src/main/sessions.test.ts",                 // written for the sh forwarder; the Windows installer has tests of its own            // a stand-in git as an executable script
  "src/main/shell-env.test.ts",                // login shells
  "src/main/launcher.test.ts",                 // the sh script and links; lobby-command.test.ts covers Windows
  "test/hook-forward.test.ts",                 // hook-forward.sh; hook-forward-windows.test.ts covers Windows
  "test/publish-preview.test.ts",              // the Mac release scripts, run by hand on a Mac only
  "test/publish-release.test.ts",
  "test/cli.test.ts",
  "test/measure-footprint.test.ts",
];

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, ...(process.platform === "win32" ? POSIX_ONLY : [])],
    // Vitest's own limit is 5 s. Tests that pass on Windows have run past it there, and a build machine is slow too.
    ...(process.platform === "win32" || process.env.CI ? { testTimeout: 30_000 } : {}),
  },
});
