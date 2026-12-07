import { expect, it } from "vitest";
import { usageText } from "./microapps-view";

it("usage text gives memory in MB and processor use in percent, each to one decimal", () => {
  expect(usageText({ id: "a", memoryMB: 91.2, cpuPercent: 0.4 })).toBe("91.2 MB · 0.4% CPU");
  expect(usageText({ id: "a", memoryMB: 91, cpuPercent: 0 })).toBe("91.0 MB · 0.0% CPU");
});
