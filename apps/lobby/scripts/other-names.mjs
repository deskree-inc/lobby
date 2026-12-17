// The names of the Windows and Linux builds (ADR 0070), shared by scripts/package-other.mjs, the release workflow and
// their tests. None holds "-darwin", so ADR 0032's update feed, which reads the Mac zip, never matches one.

const OS = { win32: "win32", linux: "linux" };

export const otherFolder = (platform, arch) => `Lobby-${OS[platform]}-${arch}`;
export const otherArchiveName = (platform, version, arch) =>
  `Lobby-${version}-${OS[platform]}-${arch}.${platform === "win32" ? "zip" : "tar.gz"}`;
export const debName = (version, arch) => `lobby_${version}_${arch === "x64" ? "amd64" : "arm64"}.deb`;
