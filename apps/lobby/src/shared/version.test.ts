import { describe, expect, it } from "vitest";
import { compareVersions, isNewer, parseVersion } from "./version";

describe("versions (ADR 0072)", () => {
  it("compares dotted numbers as numbers, missing parts as 0", () => {
    expect(compareVersions("1.10.0", "1.9.9")).toBe(1);
    expect(compareVersions("1.2", "1.2.0")).toBe(0);
    expect(compareVersions("v2.0.0", "2.0.1")).toBe(-1);
  });

  it("puts a version with a tail before the same numbers without one", () => {
    expect(compareVersions("1.0.0-beta", "1.0.0")).toBe(-1);
    expect(compareVersions("1.0.0", "1.0.0-beta")).toBe(1);
    expect(compareVersions("1.0.0-alpha", "1.0.0-beta")).toBe(-1);
  });

  it("never calls something that isn't a version newer", () => {
    expect(compareVersions("latest", "1.0.0")).toBeUndefined();
    expect(isNewer("9.9.9; rm -rf", "1.0.0")).toBe(false);
    expect(isNewer(undefined, "1.0.0")).toBe(false);
    expect(parseVersion("1.0.0.0.0")).toBeUndefined();
  });

  it("isNewer is true only for a strictly newer version", () => {
    expect(isNewer("1.0.1", "1.0.0")).toBe(true);
    expect(isNewer("1.0.0", "1.0.0")).toBe(false);
    expect(isNewer("0.9.0", "1.0.0")).toBe(false);
  });
});
