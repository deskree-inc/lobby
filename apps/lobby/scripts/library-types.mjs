#!/usr/bin/env node
// Writes templates/microapp/lobby.d.ts from the one source, apps/lobby/src/shared/library.ts.
//
//   node apps/lobby/scripts/library-types.mjs              write templates/microapp/lobby.d.ts
//   node apps/lobby/scripts/library-types.mjs <file>       write <file> instead
//
// It runs typescript's own tsc from devDependencies (TypeScript 7 has no stable compiler API) and joins
// what tsc emits into one ambient script: no import or export, so a plain-JS microapp with no build step
// gets window.lobby, document.modelContext and every type name by referencing the file.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const lobby = join(here, "..");
const root = join(lobby, "..", "..");
const SOURCE = join(lobby, "src", "shared", "library.ts");
const out = process.argv[2] === undefined ? join(root, "templates", "microapp", "lobby.d.ts") : resolve(process.argv[2]);

const tsPackage = createRequire(import.meta.url).resolve("typescript/package.json");
const tsc = join(dirname(tsPackage), JSON.parse(readFileSync(tsPackage, "utf8")).bin.tsc);

const HEADER = "// Generated from apps/lobby/src/shared/library.ts by `node apps/lobby/scripts/library-types.mjs`. "
  + "Do not edit by hand.";
const WINDOW = "interface Window {\n    lobby: LobbyLibrary;\n}";
const DOCUMENT = "interface Document {\n    modelContext: ModelContext;\n}";
const IMPORT_FROM = /^import\b.*\bfrom\s+"(\.\/[^"]+)";$/;

// One emitted module as ambient declarations: its imports and `export {};` go, and each `export ` prefix with them.
function ambient(text) {
  return text.split(/\r?\n/)
    .filter((line) => !/^import\b/.test(line) && line !== "export {};")
    .map((line) => line.replace(/^export /, ""))
    .join("\n")
    .trim();
}

const dir = mkdtempSync(join(tmpdir(), "lobby-types-"));
try {
  const result = spawnSync(process.execPath, [tsc, "--ignoreConfig", "--declaration", "--emitDeclarationOnly",
    "--target", "ES2023", "--module", "ESNext", "--moduleResolution", "bundler", "--strict", "--skipLibCheck",
    "--outDir", dir, SOURCE], { cwd: lobby, encoding: "utf8" });
  if (result.status !== 0) {
    process.stderr.write(`${result.stdout ?? ""}${result.stderr ?? ""}${result.error?.message ?? ""}\n`);
    process.exitCode = 1;
  } else {
    const library = readFileSync(join(dir, "library.d.ts"), "utf8");
    // Each module library.ts imports type-only, in its import order, so every name is declared before use.
    const imported = library.split(/\r?\n/).flatMap((line) => {
      const match = IMPORT_FROM.exec(line);
      return match === null ? [] : [readFileSync(join(dir, `${match[1]}.d.ts`), "utf8")];
    });
    const parts = [HEADER, ...imported.map(ambient), ambient(library), WINDOW, DOCUMENT];
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${parts.join("\n\n")}\n`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
