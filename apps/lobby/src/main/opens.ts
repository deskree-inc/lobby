// The record of opens: opens.log in Lobby's folder, one YYYY-MM-DD date per line, each day at most once. A Clear on the
// Privacy page replaces the file with one `cleared YYYY-MM-DD` line: no day on or before the latest such date counts, and
// none is written again, so a restart on the day of a Clear still reads zero.
import { randomBytes } from "node:crypto";
import { appendFile, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

// Days since the epoch, counted in UTC so the machine's timezone never moves a date; null for anything that
// is not a real calendar date.
function dayNumber(text: string): number | null {
  if (!DATE.test(text)) return null;
  const [year, month, day] = text.split("-").map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return Math.round(date.getTime() / DAY_MS);
}

function checkToday(today: string): number {
  const day = dayNumber(today);
  if (day === null) throw new Error("Not a date: YYYY-MM-DD expected");
  return day;
}

async function readLog(dir: string): Promise<string> {
  try {
    return await readFile(join(dir, "opens.log"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

// The latest day a Clear left in the file, or null when there is none.
function clearedDay(text: string): number | null {
  let latest: number | null = null;
  for (const line of text.split("\n")) {
    if (!line.startsWith("cleared ")) continue;
    const day = dayNumber(line.slice("cleared ".length));
    if (day !== null && (latest === null || day > latest)) latest = day;
  }
  return latest;
}

// One write at a time in this process, so calls made together still write today once.
let queue: Promise<void> = Promise.resolve();

export async function recordOpen(dir: string, today: string): Promise<void> {
  const day = checkToday(today);
  const run = queue.then(async () => {
    const text = await readLog(dir);
    if (text.split("\n").includes(today)) return;
    const cleared = clearedDay(text);
    if (cleared !== null && day <= cleared) return;
    const lead = text === "" || text.endsWith("\n") ? "" : "\n";
    await appendFile(join(dir, "opens.log"), `${lead}${today}\n`, { mode: 0o600 });
  });
  queue = run.catch(() => {});
  return run;
}

// Distinct dates from today back to 13 days before it, after the latest Clear; later, older and malformed lines are
// ignored.
export async function openedDays(dir: string, today: string): Promise<{ last14: number }> {
  const last = checkToday(today);
  const text = await readLog(dir);
  const cleared = clearedDay(text) ?? -Infinity;
  const days = new Set<number>();
  for (const line of text.split("\n")) {
    const day = dayNumber(line);
    if (day !== null && day >= last - 13 && day <= last && day > cleared) days.add(day);
  }
  return { last14: days.size };
}

// Replaces the file with the one line `cleared <today>`: a new temp file, created 0600 and exclusive, then renamed over
// it, so the mode holds even when the old file had another one.
export async function clearOpens(dir: string, today: string): Promise<void> {
  checkToday(today);
  const run = queue.then(async () => {
    const temp = join(dir, `.opens.log.${randomBytes(8).toString("hex")}.tmp`);
    try {
      await writeFile(temp, `cleared ${today}\n`, { mode: 0o600, flag: "wx" });
      await rename(temp, join(dir, "opens.log"));
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  });
  queue = run.catch(() => {});
  return run;
}
