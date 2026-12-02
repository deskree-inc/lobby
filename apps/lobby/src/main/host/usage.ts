// What each microapp is using: the memory and processor of its processes, a widget's, an open page's and a
// background page's loaded for a tool call together. Pure: it reads the numbers it is given, and nothing is done
// with the result but to show it.

export interface Usage { id: string; memoryMB: number; cpuPercent: number }

const oneDecimal = (x: number) => Math.round(x * 10) / 10;

// Sums a microapp's processes, sorted by id. A process of no microapp is left out, and a microapp with no
// process among the metrics is absent.
export function usageByMicroapp(metrics: Electron.ProcessMetric[], pids: Map<number, string>): Usage[] {
  const sums = new Map<string, { kb: number; cpu: number }>();
  for (const metric of metrics) {
    const id = pids.get(metric.pid);
    if (id === undefined) continue;
    const sum = sums.get(id) ?? { kb: 0, cpu: 0 };
    sum.kb += metric.memory.workingSetSize;
    sum.cpu += metric.cpu.percentCPUUsage;
    sums.set(id, sum);
  }
  return [...sums]
    .map(([id, sum]) => ({ id, memoryMB: oneDecimal(sum.kb / 1024), cpuPercent: oneDecimal(sum.cpu) }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// The maps together. A process id named twice counts once, under the first map that names it.
export function processIds(...maps: Map<number, string>[]): Map<number, string> {
  const all = new Map<number, string>();
  for (const map of maps) {
    for (const [pid, id] of map) if (!all.has(pid)) all.set(pid, id);
  }
  return all;
}
