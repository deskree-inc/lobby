import { describe, expect, it, vi } from "vitest";
import { keepInBackground, quietCrashes, testQuiet } from "./test-quiet";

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

describe("quietCrashes", () => {
  const fakeProcess = () => ({ on: vi.fn(), exit: vi.fn() });

  it("installs an uncaughtException listener only in quiet mode", () => {
    for (const [isPackaged, env] of [[true, { LOBBY_E2E_QUIET: "1" }], [false, {}], [false, { LOBBY_E2E_QUIET: "0" }]] as const) {
      const proc = fakeProcess();
      quietCrashes(testQuiet(isPackaged, env), proc as never, vi.fn());
      expect(proc.on).not.toHaveBeenCalled();
    }
    const proc = fakeProcess();
    quietCrashes(testQuiet(false, { LOBBY_E2E_QUIET: "1" }), proc as never, vi.fn());
    expect(proc.on).toHaveBeenCalledTimes(1);
    expect(proc.on.mock.calls[0]![0]).toBe("uncaughtException");
  });

  it("writes the error to stderr and exits with code 1", () => {
    const proc = fakeProcess();
    const write = vi.fn();
    quietCrashes(true, proc as never, write);
    const listener = proc.on.mock.calls[0]![1] as (error: Error) => void;
    listener(new TypeError("a distinctive failure"));
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]![0]).toContain("TypeError: a distinctive failure");
    expect(proc.exit).toHaveBeenCalledWith(1);
  });
});

describe("keepInBackground", () => {
  it("makes a quiet app an accessory and nothing else", () => {
    const app = { setActivationPolicy: vi.fn() };
    keepInBackground(true, app);
    expect(app.setActivationPolicy.mock.calls).toEqual([["accessory"]]);
  });

  it("makes no call in any other app", () => {
    for (const [isPackaged, env] of [[true, { LOBBY_E2E_QUIET: "1" }], [false, {}], [false, { LOBBY_E2E_QUIET: "0" }]] as const) {
      const app = { setActivationPolicy: vi.fn() };
      keepInBackground(testQuiet(isPackaged, env), app);
      expect(app.setActivationPolicy).not.toHaveBeenCalled();
    }
  });
});
