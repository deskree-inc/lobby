// A microapp folder's digest: SHA-256 over every regular file's relative path and bytes, in path order, so the host and a
// guest can tell whether they hold the same copy. For each file: the path's UTF-8 bytes, a 0 byte, the content's length
// as 8 bytes big-endian, then the content, so no two folders run together into the same bytes. Anything that is neither
// a file nor a folder, a symbolic link for example, is refused, so the digest never reads outside the folder.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const NOT_PLAIN = "A microapp folder can hold only files and folders.";

async function files(dir: string, prefix: string, into: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) await files(join(dir, entry.name), path, into);
    else if (entry.isFile()) into.push(path);
    else throw new Error(NOT_PLAIN);
  }
}

export async function folderDigest(dir: string): Promise<string> {
  const paths: string[] = [];
  await files(dir, "", paths);
  const sorted = paths.map((p) => Buffer.from(p, "utf8")).sort(Buffer.compare);
  const hash = createHash("sha256");
  for (const path of sorted) {
    const content = await readFile(join(dir, path.toString("utf8")));
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(content.length));
    hash.update(path).update(Buffer.of(0)).update(length).update(content);
  }
  return hash.digest("hex");
}
