// The types of other-names.mjs, for the TypeScript tests that import it.
export declare function otherFolder(platform: "win32" | "linux", arch: string): string;
export declare function otherArchiveName(platform: "win32" | "linux", version: string, arch: string): string;
export declare function debName(version: string, arch: string): string;
export declare function setupName(version: string, arch: string): string;
export declare function nupkgName(version: string): string;
export declare const RELEASES: "RELEASES";
