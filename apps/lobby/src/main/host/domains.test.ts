import { describe, expect, it, vi } from "vitest";
import type { PermissionKey } from "../microapps/manifest";
import { renewOnDomains } from "./domains";

describe("a microapp's outside addresses, switched while it is open", () => {
  it("a domain switched off loads its page and its widget again; one switched on, or another switch, does not", () => {
    let tell: (id: string, p: PermissionKey, on: boolean) => void = () => undefined;
    const reload = vi.fn(() => true);
    const reloadWidget = vi.fn();
    renewOnDomains({ surfaces: { reload }, reloadWidget, grants: { onChange: (cb) => { tell = cb; return () => undefined; } } });
    tell("caller", "domain:granted.example.com", true);
    tell("caller", "sessions", false);
    expect(reload).not.toHaveBeenCalled();
    expect(reloadWidget).not.toHaveBeenCalled();
    tell("caller", "domain:granted.example.com", false);
    expect(reload.mock.calls).toEqual([["caller"]]);
    expect(reloadWidget.mock.calls).toEqual([["caller"]]);
  });
});
