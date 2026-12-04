import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMAND_NAMES, createCommands, type Commands, type MicroappInfo, type Result, type Surfaces } from "../commands";
import { folderRegistry } from "../microapps/registry";
import { markUntrusted } from "./microapp-tools";
import { callConnectorTool, connectorTools } from "./tools";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/microapps");

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-connector-tools-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const stillSurfaces = (): Surfaces => ({
  where: () => "no",
  open: async () => {},
  close: async () => {},
  bringForward: () => {},
});

async function realCommands(): Promise<Commands> {
  return createCommands({ registry: await folderRegistry(fixtures), dir, layout: { widgets: [] }, surfaces: stillSurfaces() });
}

// A Commands that counts its runs and answers each with the result given.
function countingCommands(result: Result<unknown>): Commands & { runs: unknown[][] } {
  const runs: unknown[][] = [];
  return {
    runs,
    run: async (name, input) => { runs.push([name, input]); return result; },
    onBoardChange: () => () => {},
  };
}

const SIZES = ["small", "medium", "large"];
const WHERE = ["inside", "outside"];

// Task 23's table of each command's input.
const INPUTS: Record<string, { fields: string[]; required: string[]; enums: Record<string, string[]> }> = {
  list_microapps: { fields: [], required: [], enums: {} },
  read_board: { fields: [], required: [], enums: {} },
  add_widget: { fields: ["id", "size", "column", "row"], required: ["id"], enums: { size: SIZES } },
  remove_widget: { fields: ["id"], required: ["id"], enums: {} },
  move_widget: { fields: ["id", "column", "row", "size"], required: ["id"], enums: { size: SIZES } },
  open_microapp: { fields: ["id", "where"], required: ["id"], enums: { where: WHERE } },
  close_microapp: { fields: ["id"], required: ["id"], enums: {} },
  bring_forward: { fields: [], required: [], enums: {} },
  start_microapp_draft: { fields: [], required: [], enums: {} },
};

const BANNED = ["harness", "setting", "permission", "claude", "cursor", "codex", "hook", "grant", "config", "approv"];

const textOf = (result: { content: { text: string }[] }): string => {
  expect(result.content).toHaveLength(1);
  return result.content[0]!.text;
};

describe("connector tools", () => {
  it("connectorTools names the eight commands and start_microapp_draft, and nothing else", () => {
    expect(connectorTools().map((t) => t.name)).toEqual([...COMMAND_NAMES, "start_microapp_draft"]);
  });

  it("no tool's name or description mentions a harness, a setting or a permission", () => {
    for (const tool of connectorTools()) {
      const text = JSON.stringify(tool).toLowerCase();
      for (const word of BANNED) expect(text, `${tool.name} ${word}`).not.toContain(word);
      expect(tool.description.length).toBeGreaterThan(0);
    }
  });

  it("each tool's input schema names exactly the fields of its command's input", () => {
    const tools = connectorTools();
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(INPUTS).sort());
    for (const tool of tools) {
      const want = INPUTS[tool.name]!;
      const schema = tool.inputSchema as {
        type: string; properties: Record<string, { type: string; enum?: string[]; minimum?: number }>;
        required?: string[]; additionalProperties: boolean; anyOf?: unknown;
      };
      expect(schema.type, tool.name).toBe("object");
      expect(schema.additionalProperties, tool.name).toBe(false);
      expect(Object.keys(schema.properties), tool.name).toEqual(want.fields);
      if (want.required.length === 0) expect("required" in schema, tool.name).toBe(false);
      else expect(schema.required, tool.name).toEqual(want.required);
      expect("anyOf" in schema, tool.name).toBe(false);
      for (const [field, prop] of Object.entries(schema.properties)) {
        expect(prop.enum, `${tool.name}.${field}`).toEqual(want.enums[field]);
        if (field === "column") expect(prop, `${tool.name}.${field}`).toEqual({ type: "integer", minimum: 0, maximum: 4 });
        else if (field === "row") expect(prop, `${tool.name}.${field}`).toEqual({ type: "integer", minimum: 0 });
        else expect(prop.type, `${tool.name}.${field}`).toBe("string");
      }
    }
    expect(tools.find((t) => t.name === "move_widget")!.description).toMatch(/or both/i);
  });

  it("a refused command comes back with isError and its reason", async () => {
    const commands = await realCommands();
    const refused = await callConnectorTool(commands, "remove_widget", { id: "both" });
    expect(refused.isError).toBe(true);
    expect(JSON.parse(textOf(refused))).toEqual({ ok: false, reason: "That widget is not on the board." });

    const moved = await callConnectorTool(commands, "move_widget", { id: "nope" });
    expect(moved.isError).toBe(true);
    expect(JSON.parse(textOf(moved))).toEqual(await commands.run("move_widget", { id: "nope" }));

    const accepted = await callConnectorTool(commands, "add_widget", { id: "both" });
    expect("isError" in accepted).toBe(false);
    expect(JSON.parse(textOf(accepted))).toEqual({ ok: true, value: { widgets: [{ id: "both", size: "medium", column: 0, row: 0 }] } });
  });

  it("a name outside COMMAND_NAMES is refused without reaching a command", async () => {
    const commands = countingCommands({ ok: true, value: null });
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty", "install", "", "LIST_MICROAPPS"]) {
      const result = await callConnectorTool(commands, name, {});
      expect(result, name).toEqual({ content: [{ type: "text", text: "There is no tool of that name." }], isError: true });
    }
    expect(commands.runs).toHaveLength(0);
    await callConnectorTool(commands, "read_board", {});
    expect(commands.runs).toEqual([["read_board", {}]]);
  });

  it("list_microapps through the tool equals the command's value with each name and description marked", async () => {
    const commands = await realCommands();
    const result = await callConnectorTool(commands, "list_microapps", {});
    expect("isError" in result).toBe(false);
    const own = await commands.run("list_microapps", {}) as { ok: true; value: MicroappInfo[] };
    expect(own.value.length).toBeGreaterThan(0);
    expect(JSON.parse(textOf(result))).toEqual({
      ok: true,
      value: own.value.map((m) => ({ ...m, name: markUntrusted(m.id, m.name), description: markUntrusted(m.id, m.description) })),
    });
  });
});
