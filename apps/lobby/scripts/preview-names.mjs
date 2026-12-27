// The names of the unsigned preview (issue #264; ADR 0063 for the disk image) and of the signed release, shared by
// scripts/package.mjs, scripts/publish-preview.mjs, scripts/publish-release.mjs and their tests. No preview name holds
// "-darwin" or "-mac" next to an arch in the zip, so ADR 0032's update feed can never match the preview's zip. The
// signed release's zip is named as that feed expects, `-darwin-arm64`.

export const APP_FOLDER = "Lobby-darwin-arm64";
export const APP_NAME = "Lobby.app";

export const zipName = (version) => `Lobby-${version}-unsigned-arm64.zip`;
export const dmgName = (version) => `Lobby-${version}-unsigned-arm64.dmg`;
export const tagName = (version) => `v${version}-unsigned`;

export const releaseZipName = (version) => `Lobby-${version}-darwin-arm64.zip`;
export const releaseDmgName = (version) => `Lobby-${version}-arm64.dmg`;
export const releaseTagName = (version) => `v${version}`;

// What a release says is new, from docs/releases/<version>.md (ADR 0103): the text without its comments, or "" when
// nothing in it says anything, as with only headings and empty list lines.
export function releaseText(file) {
  const text = file.replace(/<!--[\s\S]*?-->/g, "").trim();
  const says = text.split("\n").some((line) => !/^\s*#/.test(line) && /[\p{L}\p{N}]/u.test(line));
  return says ? text : "";
}
