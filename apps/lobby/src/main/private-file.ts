import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { join } from "node:path";

// A new temp file, created 0600 (or the mode given) and exclusive so it is never readable by others, then
// renamed over the target: the mode holds even when the target already existed with another one. With exactMode the
// open file is set to exactly that mode before the rename, whatever the umask, so no path is ever chmod-ed afterwards.
export async function writePrivate(dir: string, name: string, content: string, mode = 0o600, options: { exactMode?: boolean } = {}): Promise<void> {
  const target = join(dir, name);
  const temp = join(dir, `.${name}.${randomBytes(8).toString("hex")}.tmp`);
  const handle = await open(temp, "wx", mode);
  try {
    await handle.writeFile(content, "utf8");
    if (options.exactMode) await handle.chmod(mode);
    await handle.sync();
  } catch (error) {
    await handle.close();
    await rm(temp, { force: true });
    throw error;
  }
  await handle.close();
  try {
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

// writePrivate, done before it returns: for a setting whose caller is told it is saved only once it is on disk.
export function writePrivateSync(dir: string, name: string, content: string, mode = 0o600): void {
  const target = join(dir, name);
  const temp = join(dir, `.${name}.${randomBytes(8).toString("hex")}.tmp`);
  const fd = openSync(temp, "wx", mode);
  try {
    writeFileSync(fd, content, "utf8");
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    rmSync(temp, { force: true });
    throw error;
  }
  closeSync(fd);
  try {
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
