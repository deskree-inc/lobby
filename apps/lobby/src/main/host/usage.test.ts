import { describe, expect, it } from "vitest";
import { processIds, usageByMicroapp } from "./usage";

// Stand-in metrics: only the fields usage.ts reads. Memory is in kilobytes, as Electron reports it.
const metric = (pid: number, kb: number, cpu: number) =>
  ({ pid, type: "Tab", memory: { workingSetSize: kb }, cpu: { percentCPUUsage: cpu } }) as unknown as Electron.ProcessMetric;

describe("usage by microapp", () => {
  it("a microapp with a widget and an open page reports the sum of both processes", () => {
    const pids = new Map([[201, "sessions-probe"], [301, "sessions-probe"]]);
    expect(usageByMicroapp([metric(201, 2048, 1.5), metric(301, 3072, 2.5)], pids))
      .toEqual([{ id: "sessions-probe", memoryMB: 5, cpuPercent: 4 }]);
  });

  it("a process that belongs to no microapp is left out", () => {
    const pids = new Map([[201, "sessions-probe"]]);
    // The browser and GPU processes, named by no microapp.
    const others = [metric(1, 204800, 12), metric(2, 102400, 3)];
    expect(usageByMicroapp([...others, metric(201, 1024, 1)], pids))
      .toEqual([{ id: "sessions-probe", memoryMB: 1, cpuPercent: 1 }]);
    expect(usageByMicroapp(others, pids)).toEqual([]);
  });

  it("a microapp with nothing running is absent", () => {
    // The intruder's process has exited since the map was read: it has no metric.
    const pids = new Map([[201, "sessions-probe"], [202, "intruder"]]);
    expect(usageByMicroapp([metric(201, 1024, 0)], pids)).toEqual([{ id: "sessions-probe", memoryMB: 1, cpuPercent: 0 }]);
    expect(usageByMicroapp([metric(201, 1024, 0)], new Map())).toEqual([]);
  });

  it("a process named by both maps counts once", () => {
    const frames = new Map([[201, "sessions-probe"]]);
    const pages = new Map([[201, "sessions-probe"], [301, "intruder"]]);
    expect(usageByMicroapp([metric(201, 2048, 3), metric(301, 1024, 1)], processIds(frames, pages))).toEqual([
      { id: "intruder", memoryMB: 1, cpuPercent: 1 },
      { id: "sessions-probe", memoryMB: 2, cpuPercent: 3 },
    ]);
    // Two maps that disagree on a process: the first one names it.
    expect(processIds(new Map([[201, "sessions-probe"]]), new Map([[201, "intruder"]]))).toEqual(new Map([[201, "sessions-probe"]]));
  });

  it("memory is in megabytes and both numbers are rounded to one decimal", () => {
    expect(usageByMicroapp([metric(201, 1536, 0)], new Map([[201, "a"]]))).toEqual([{ id: "a", memoryMB: 1.5, cpuPercent: 0 }]);
    // Each number is rounded once, after the sum: rounding each process first would give 0.
    const pids = new Map([[201, "a"], [202, "a"]]);
    expect(usageByMicroapp([metric(201, 51, 0.04), metric(202, 51, 0.04)], pids)).toEqual([{ id: "a", memoryMB: 0.1, cpuPercent: 0.1 }]);
    // Sorted by id.
    const three = new Map([[1, "zeta"], [2, "alpha"], [3, "mid"]]);
    expect(usageByMicroapp([metric(1, 1024, 0), metric(2, 1024, 0), metric(3, 1024, 0)], three).map((u) => u.id))
      .toEqual(["alpha", "mid", "zeta"]);
  });
});
