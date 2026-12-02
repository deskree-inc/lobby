import { describe, expect, it, vi } from "vitest";
import type { ToolDef } from "./microapps/manifest";
import type { ToolRegistry } from "./microapps/tools";
import { testTools } from "./test-tools";

const echo: ToolDef = { name: "echo", description: "Gives back the text.", inputSchema: { type: "object", properties: {} } };

const stand = () => {
  const own = [echo];
  const tools = {
    listed: vi.fn(() => own),
    registered: vi.fn(() => ["echo"]),
    register: vi.fn(),
    unregister: vi.fn(),
    unregisterAll: vi.fn(),
    call: vi.fn(),
  };
  return { tools: tools as unknown as ToolRegistry, own, spies: tools };
};

describe("testTools", () => {
  it("a packaged app never gets the test hook, whatever the environment holds", () => {
    expect(testTools(true, { LOBBY_E2E_TOOLS: "1" }, stand().tools)).toBeUndefined();
    expect(testTools(true, {}, stand().tools)).toBeUndefined();
  });

  it("an unpackaged app gets it only when LOBBY_E2E_TOOLS is 1", () => {
    for (const value of [undefined, "", "0", "true", "yes", " 1"]) {
      expect(testTools(false, value === undefined ? {} : { LOBBY_E2E_TOOLS: value }, stand().tools), String(value)).toBeUndefined();
    }
  });

  it("the hook reads copies and changes nothing", () => {
    const { tools, own, spies } = stand();
    const hook = testTools(false, { LOBBY_E2E_TOOLS: "1" }, tools);
    const listed = hook?.listed("tool-owner");
    expect(listed).toEqual([echo]);
    expect(listed?.[0]).not.toBe(own[0]);
    expect(hook?.registered("tool-owner")).toEqual(["echo"]);
    expect(Object.keys(hook ?? {}).sort()).toEqual(["listed", "registered"]);
    for (const spy of [spies.register, spies.unregister, spies.unregisterAll, spies.call]) expect(spy).not.toHaveBeenCalled();
  });
});
