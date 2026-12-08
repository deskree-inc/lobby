// The list of available microapps beside Home: what the search box keeps.

// A plain, case-insensitive search of the name and the description for the query as typed, trimmed. An empty
// query matches everything, and nothing in the query is read as a pattern.
export function matches(app: { name: string; description: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return app.name.toLowerCase().includes(q) || app.description.toLowerCase().includes(q);
}

// What a running microapp is using, as usage() in the main process reads it.
export interface Usage { id: string; memoryMB: number; cpuPercent: number }

// The line beside a running microapp in the list: memory in MB and processor use in percent, each to one decimal.
export function usageText(u: Usage): string {
  return `${u.memoryMB.toFixed(1)} MB · ${u.cpuPercent.toFixed(1)}% CPU`;
}
