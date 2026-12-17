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
