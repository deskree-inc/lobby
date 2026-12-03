import { describe, expect, it } from "vitest";
import { testQuiet } from "./test-quiet";

describe("testQuiet", () => {
  it("quiet mode is on only in an unpackaged app with LOBBY_E2E_QUIET=1", () => {
    expect(testQuiet(true, { LOBBY_E2E_QUIET: "1" })).toBe(false);
    expect(testQuiet(true, {})).toBe(false);
    for (const value of [undefined, "", "0", "true", "yes", " 1"]) {
      expect(testQuiet(false, value === undefined ? {} : { LOBBY_E2E_QUIET: value }), String(value)).toBe(false);
    }
    expect(testQuiet(false, { LOBBY_E2E_QUIET: "1" })).toBe(true);
  });
});
