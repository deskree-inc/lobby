// A size as Finder writes it: 1000 bytes to a KB, a whole number of KB, one decimal of MB. Used by the review and the
// Community tab, so the two say the same size.
export function sizeWords(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  // (decided on the rounded value, so 999,600 bytes reads 1.0 MB, not 1000 KB)
  if (Math.round(bytes / 1000) < 1000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / (1000 * 1000)).toFixed(1)} MB`;
}
