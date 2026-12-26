import { describe, expect, it, vi } from "vitest";
import type { PermissionKey } from "../microapps/manifest";
import { renewOnPeers } from "./peers";

function setup(where: "no" | "inside" | "outside") {
  let tell: (id: string, p: PermissionKey, on: boolean) => void = () => undefined;
  const surfaces = { where: () => where, reload: vi.fn(() => true), close: vi.fn(async () => undefined) };
  renewOnPeers({ surfaces, grants: { onChange: (cb) => { tell = cb; return () => undefined; } } });
  return { surfaces, tell: (...change: Parameters<typeof tell>) => tell(...change) };
}

describe("a microapp's peer connections, switched while its page is open", () => {
  it("on, the open page loads again, so its new document may connect", () => {
    const { surfaces, tell } = setup("inside");
    tell("caller", "peer-connections", true);
    expect(surfaces.reload.mock.calls).toEqual([["caller"]]);
    expect(surfaces.close).not.toHaveBeenCalled();
  });

  it("off, the open page is closed, which ends the connections it has", () => {
    const { surfaces, tell } = setup("outside");
    tell("caller", "peer-connections", false);
    expect(surfaces.close.mock.calls).toEqual([["caller"]]);
    expect(surfaces.reload).not.toHaveBeenCalled();
  });

  it("another switch, or a page that is not open, changes nothing", () => {
    const open = setup("inside");
    open.tell("caller", "microphone", false);
    const shut = setup("no");
    shut.tell("caller", "peer-connections", true);
    shut.tell("caller", "peer-connections", false);
    for (const { surfaces } of [open, shut]) {
      expect(surfaces.reload).not.toHaveBeenCalled();
      expect(surfaces.close).not.toHaveBeenCalled();
    }
  });
});
