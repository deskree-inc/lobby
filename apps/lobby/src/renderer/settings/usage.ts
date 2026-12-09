// What a running microapp is using, as usage() in the main process reads it, and the words its settings page shows
// beside the version.
export interface Usage { id: string; memoryMB: number; cpuPercent: number }

// Memory in MB and processor use in percent, each to one decimal.
export function usageText(u: Usage): string {
  return `${u.memoryMB.toFixed(1)} MB · ${u.cpuPercent.toFixed(1)}% CPU`;
}
