// The names of the Windows and Linux builds (ADR 0070), shared by scripts/package-other.mjs, the release workflow and
// their tests. None holds "-darwin", so ADR 0032's update feed, which reads the Mac zip, never matches one.
//
// The Windows installer (ADR 0079) adds three: the setup program people download, and the full package and RELEASES
// list Squirrel.Windows updates from. update.electronjs.org finds the release by the "-win32-x64" in the names of the
// zip and the setup program, then reads RELEASES from the same release: so RELEASES keeps that exact name.

const OS = { win32: "win32", linux: "linux" };

export const otherFolder = (platform, arch) => `Lobby-${OS[platform]}-${arch}`;
export const otherArchiveName = (platform, version, arch) =>
  `Lobby-${version}-${OS[platform]}-${arch}.${platform === "win32" ? "zip" : "tar.gz"}`;
export const debName = (version, arch) => `lobby_${version}_${arch === "x64" ? "amd64" : "arm64"}.deb`;
export const setupName = (version, arch) => `Lobby-${version}-win32-${arch}-setup.exe`;
export const nupkgName = (version) => `Lobby-${version}-full.nupkg`;
export const RELEASES = "RELEASES";
