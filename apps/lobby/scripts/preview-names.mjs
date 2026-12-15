// The names of the unsigned preview (issue #264; ADR 0063 for the disk image), shared by scripts/package.mjs,
// scripts/publish-preview.mjs and their tests. No name holds "-darwin" or "-mac" next to an arch in the zip, so ADR
// 0032's update feed can never match the preview's zip.

export const APP_FOLDER = "Lobby-darwin-arm64";
export const APP_NAME = "Lobby.app";

export const zipName = (version) => `Lobby-${version}-unsigned-arm64.zip`;
export const dmgName = (version) => `Lobby-${version}-unsigned-arm64.dmg`;
export const tagName = (version) => `v${version}-unsigned`;
