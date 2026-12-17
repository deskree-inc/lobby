// Which of two versions is newer, for Lobby's own releases and for microapps (ADR 0074). A version is dotted whole
// numbers, with an optional leading "v" and an optional "-" tail ("0.1.1-unsigned", "1.2"). Missing parts count as 0.
// Equal numbers with a tail on only one side: the one without the tail is newer, as in semver. Anything that is not a
// version gives undefined, so a made-up string never reads as an update.
const VERSION = /^v?(\d{1,9}(?:\.\d{1,9}){0,3})(?:-([0-9A-Za-z.-]{1,64}))?$/;

export function parseVersion(text: unknown): { parts: number[]; tail?: string } | undefined {
  if (typeof text !== "string") return undefined;
  const m = VERSION.exec(text.trim());
  if (m === null) return undefined;
  return { parts: m[1]!.split(".").map(Number), ...(m[2] === undefined ? {} : { tail: m[2] }) };
}

// Below zero when a is older, above when it is newer, 0 when the same; undefined when either is not a version.
export function compareVersions(a: unknown, b: unknown): number | undefined {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (x === undefined || y === undefined) return undefined;
  for (let i = 0; i < Math.max(x.parts.length, y.parts.length); i++) {
    const d = (x.parts[i] ?? 0) - (y.parts[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  if (x.tail === y.tail) return 0;
  if (x.tail === undefined) return 1;
  if (y.tail === undefined) return -1;
  return x.tail < y.tail ? -1 : 1;
}

// Whether `candidate` is newer than `current`; false when either is not a version.
export const isNewer = (candidate: unknown, current: unknown): boolean => (compareVersions(candidate, current) ?? 0) > 0;
