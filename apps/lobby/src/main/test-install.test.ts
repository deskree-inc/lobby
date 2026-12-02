import { describe, expect, it, vi } from "vitest";
import type { InstalledMicroapps } from "./microapps/installed";
import { testInstall } from "./test-install";

const stand = () => {
  const install = vi.fn(async () => undefined);
  const uninstall = vi.fn(async () => undefined);
  return { installed: { install, uninstall } as unknown as InstalledMicroapps, install, uninstall };
};

describe("testInstall", () => {
  it("a packaged app never gets the test hook, whatever the environment holds", () => {
    expect(testInstall(true, { LOBBY_E2E_INSTALL: "1" }, stand().installed)).toBeUndefined();
    expect(testInstall(true, {}, stand().installed)).toBeUndefined();
  });

  it("an unpackaged app gets it only when LOBBY_E2E_INSTALL is 1", () => {
    for (const value of [undefined, "", "0", "true", "yes", " 1"]) {
      expect(testInstall(false, value === undefined ? {} : { LOBBY_E2E_INSTALL: value }, stand().installed), String(value)).toBeUndefined();
    }
  });

  it("the hook installs a folder as a folder source and uninstalls by id", async () => {
    const { installed, install, uninstall } = stand();
    const hook = testInstall(false, { LOBBY_E2E_INSTALL: "1" }, installed);
    await hook?.install("some/folder");
    await hook?.uninstall("widget-only");
    expect(install).toHaveBeenCalledWith("some/folder", { kind: "folder", path: "some/folder" });
    expect(uninstall).toHaveBeenCalledWith("widget-only");
  });
});
