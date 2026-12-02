// The glance's rows: which sessions are shown, with which text, in what order.
// Pure and self-contained: it imports nothing and builds no markup. The page puts text in as text.

export const LABELS = { running: "Running", waiting: "Waiting", idle: "Idle", finished: "Finished", stale: "Stale" };

const NEEDS_YOU = ["waiting", "idle", "finished"];

const isObject = (value) => typeof value === "object" && value !== null;

function titleOf(record) {
  const { title, cwd } = record;
  if (typeof title === "string" && title.trim() !== "") return title;
  if (typeof cwd === "string") {
    const parts = cwd.split("/").filter((part) => part !== "");
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return "";
}

function detailOf(record, status) {
  if (status === "waiting") return typeof record.waitingTool === "string" ? record.waitingTool : "";
  if (status === "idle") return "Waiting for your next message";
  return "";
}

function toRow(record) {
  const status = typeof record.status === "string" ? record.status : "";
  return {
    key: typeof record.key === "string" ? record.key : "",
    title: titleOf(record),
    status,
    label: Object.hasOwn(LABELS, status) ? LABELS[status] : "",
    detail: detailOf(record, status),
    canCopy: record.harness === "claude-code",
  };
}

const timeOf = (record) => (typeof record.lastEventAt === "number" && Number.isFinite(record.lastEventAt) ? record.lastEventAt : null);
const keyOf = (record) => (typeof record.key === "string" ? record.key : "");

// Newest first; a missing time last; ties by key; Array.prototype.sort is stable, so input order settles the rest.
function newestFirst(a, b) {
  const ta = timeOf(a);
  const tb = timeOf(b);
  if (ta !== tb) {
    if (ta === null) return 1;
    if (tb === null) return -1;
    return tb - ta;
  }
  const ka = keyOf(a);
  const kb = keyOf(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

function objects(records) {
  return Array.isArray(records) ? records.filter(isObject) : [];
}

export function needsYouRows(records) {
  const kept = objects(records).filter((record) => NEEDS_YOU.includes(record.status));
  return NEEDS_YOU.flatMap((status) =>
    kept
      .filter((record) => record.status === status)
      .sort(newestFirst)
      .map(toRow),
  );
}

export function allRows(records) {
  return objects(records).sort(newestFirst).map(toRow);
}

export function emptyMessage(feed) {
  if (!isObject(feed) || feed.granted !== true) {
    return "Lobby's access to your sessions is switched off for this microapp";
  }
  if (needsYouRows(feed.records).length > 0) return null;
  const connected =
    Array.isArray(feed.harnesses) &&
    feed.harnesses.some((h) => isObject(h) && (h.state === "installed-silent" || h.state === "receiving"));
  return connected ? "Nothing needs you" : "No harness is connected";
}
