import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { parseManifest } from "../src/main/microapps/manifest";

const GUIDE = fileURLToPath(new URL("../../../docs/microapps/guide.md", import.meta.url));
const SKILL = fileURLToPath(new URL("../../../docs/microapps/skill/SKILL.md", import.meta.url));
const TYPES = fileURLToPath(new URL("../../../templates/microapp/lobby.d.ts", import.meta.url));

const guide = () => readFileSync(GUIDE, "utf8");

// The shared-session calls (stage 4 Task 90) wait for the guide's chapter on shared sessions, which Task 103 writes;
// that task removes this list. No other call may be left out.
const NOT_IN_GUIDE_YET = ["shared.open", "shared.current", "shared.send", "shared.onMessage", "shared.onChange", "shared.leave"];

// The lines of the body of `interface <name> {`, found by brace depth, each with its depth inside the body.
function body(text: string, name: string): { line: string; depth: number }[] {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`interface ${name} {`));
  expect(start, `interface ${name} in lobby.d.ts`).toBeGreaterThanOrEqual(0);
  const out: { line: string; depth: number }[] = [];
  let depth = 1;
  for (const line of lines.slice(start + 1)) {
    const at = depth;
    for (const ch of line) {
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
    }
    if (depth <= 0) break;
    out.push({ line, depth: at });
  }
  return out;
}

it("every call in lobby.d.ts is named in the guide", () => {
  const types = readFileSync(TYPES, "utf8");

  // A `name: {` line at the body's depth opens a group; a `name(` line is a call in the open group, or a top-level one.
  const calls: string[] = [];
  let group: string | undefined;
  for (const { line, depth } of body(types, "LobbyLibrary")) {
    const opens = /^\s*([A-Za-z_$][\w$]*)\s*:\s*\{\s*$/.exec(line);
    const call = /^\s*([A-Za-z_$][\w$]*)\s*\(/.exec(line);
    if (depth === 1) {
      if (opens) group = opens[1];
      else if (call) calls.push(call[1]!);
    } else if (depth === 2 && group !== undefined) {
      // The group's closing brace brings the depth back to the body's.
      if (/^\s*\}/.test(line)) group = undefined;
      else if (call) calls.push(`${group}.${call[1]!}`);
    }
  }
  const methods = body(types, "ModelContext")
    .filter(({ depth }) => depth === 1)
    .map(({ line }) => /^\s*([A-Za-z_$][\w$]*)\s*\(/.exec(line)?.[1])
    .filter((m): m is string => m !== undefined);

  expect(calls.length).toBeGreaterThan(0);
  expect(methods.length).toBeGreaterThan(0);
  const text = guide();
  for (const call of calls.filter((c) => !NOT_IN_GUIDE_YET.includes(c))) expect(text, call).toContain(`\`window.lobby.${call}\``);
  for (const method of methods) expect(text, method).toContain(`\`document.modelContext.${method}\``);
});

it("every manifest field parseManifest reads is named in the guide", () => {
  const recorders: Set<string>[] = [];
  // Records every string key read from the object, then reads it as usual.
  const recording = <T extends object>(target: T): T => {
    const keys = new Set<string>();
    recorders.push(keys);
    return new Proxy(target, {
      get(t, key, receiver) {
        if (typeof key === "string") keys.add(key);
        return Reflect.get(t, key, receiver);
      },
    });
  };
  const manifest = recording({
    id: "guide-probe",
    name: "Guide probe",
    version: "1.0.0",
    description: "A manifest for the guide's test.",
    page: "page.html",
    widget: recording({ file: "widget.html", sizes: ["small"] }),
    permissions: ["sessions"],
    tools: [recording({
      name: "probe",
      description: "A tool for the guide's test.",
      inputSchema: { type: "object", properties: {} },
    })],
    uses: [recording({ microapp: "other-app", tools: ["other_tool"] })],
    network: ["api.example.com"],
    folders: [recording({ purpose: "Notes to read", write: false })],
  });

  parseManifest(manifest, "/microapp");
  // Copied at once, so nothing read after parseManifest is counted.
  const read = recorders.map((keys) => [...keys]);

  expect(read).toHaveLength(5);
  const text = guide();
  for (const keys of read) {
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(text, key).toContain(`\`${key}\``);
  }
});

it("every code block marked as lobby.json in the guide passes parseManifest", () => {
  const blocks: string[] = [];
  let open: string[] | undefined;
  for (const line of guide().split("\n")) {
    if (open === undefined) {
      if (line === "```json lobby.json") open = [];
    } else if (line.startsWith("```")) {
      blocks.push(open.join("\n"));
      open = undefined;
    } else {
      open.push(line);
    }
  }

  expect(blocks.length).toBeGreaterThan(0);
  for (const block of blocks) {
    expect(() => parseManifest(JSON.parse(block), "/microapp"), block).not.toThrow();
  }
});

it("SKILL.md's body equals the guide's", () => {
  const skill = readFileSync(SKILL, "utf8");
  expect(skill.startsWith("---\n")).toBe(true);
  const lines = skill.split("\n");
  const close = lines.indexOf("---", 1);
  expect(close).toBeGreaterThan(0);
  const header = lines.slice(1, close);
  expect(header).toContain("name: lobby-microapp");
  expect(header.some((line) => line.startsWith("description: "))).toBe(true);
  expect(lines[close + 1]).toBe("");
  expect(lines.slice(close + 2).join("\n")).toBe(guide());
});
