// The walking skeleton (plan Task 7b): one rough path from a real hook to the window.
// No token check, no state machine, no persistence. Task 11 deletes this file.
import { chmod, copyFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

export interface SkeletonEvent {
  hookEventName: string;
  sessionId: string;
}

// The preload repeats this channel name as a literal: a sandboxed preload cannot import this file.
export const SKELETON_EVENT = "skeleton:event";

export async function startSkeleton(opts: {
  dir: string; // app.getPath("userData")
  scriptPath: string; // the hook-forward.sh to copy
  onEvent(e: SkeletonEvent): void;
}): Promise<{ port: number; close(): Promise<void> }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      // Only the event name and session id leave here; the rest of the body (prompt text,
      // tool input, paths) is dropped, as is anything that is not such an object.
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        body = undefined;
      }
      if (typeof body === "object" && body !== null) {
        const { hook_event_name: hookEventName, session_id: sessionId } = body as Record<string, unknown>;
        if (typeof hookEventName === "string" && typeof sessionId === "string") {
          opts.onEvent({ hookEventName, sessionId });
        }
      }
      // Every request gets an empty 200, so a hook never carries a decision.
      res.writeHead(200).end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  const close = () => new Promise<void>((resolve) => server.close(() => resolve()));

  try {
    // The script reads its address file from its own folder, so it is copied beside it.
    const script = join(opts.dir, "hook-forward.sh");
    await copyFile(opts.scriptPath, script);
    await chmod(script, 0o700);

    // Written last; writeFile's mode applies only when it creates the file, so chmod as well.
    const conf = join(opts.dir, "ingest-claude-code.conf");
    await writeFile(conf, `url = "http://127.0.0.1:${port}/hooks/claude-code"\n`, { mode: 0o600 });
    await chmod(conf, 0o600);
  } catch (error) {
    await close();
    throw error;
  }

  return { port, close };
}
