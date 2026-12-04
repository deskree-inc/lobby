import { describe, expect, it, vi } from "vitest";
import { testHost } from "./test-host";

const stand = () => ({ start: vi.fn(async () => ({ ok: true as const })), stop: vi.fn() });

describe("testHost", () => {
  it("the host hook exists only in an unpackaged app with LOBBY_E2E_HOST=1", async () => {
    expect(testHost(true, { LOBBY_E2E_HOST: "1" }, stand())).toBeUndefined();
    expect(testHost(true, {}, stand())).toBeUndefined();
    for (const value of [undefined, "", "0", "true", "yes", " 1"]) {
      expect(testHost(false, value === undefined ? {} : { LOBBY_E2E_HOST: value }, stand()), String(value)).toBeUndefined();
    }

    const pages = stand();
    const hook = testHost(false, { LOBBY_E2E_HOST: "1" }, pages);
    expect(Object.keys(hook ?? {}).sort()).toEqual(["start", "stop"]);
    expect(await hook?.start("session-probe", "a".repeat(32))).toEqual({ ok: true });
    expect(pages.start).toHaveBeenCalledWith("session-probe", "a".repeat(32));
    hook?.stop("a".repeat(32));
    expect(pages.stop).toHaveBeenCalledWith("a".repeat(32));
  });
});
