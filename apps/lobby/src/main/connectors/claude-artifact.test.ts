import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PermissionBroker } from "../permissions/broker";
import { startPermissionEndpoint, type PermissionEndpoint } from "../permissions/mcp-endpoint";
import { pageIn, readArtifactLink } from "./claude-artifact";

const LINK = "https://claude.ai/artifact/made-up-release-day";
// It holds the closing tag itself and a character of more than one byte.
const PAGE = "<!doctype html><title>Día</title>\n</cowritten-artifact-html>\n<p>still the page</p>\n";
let dir: string;
let endpoint: PermissionEndpoint;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-artifact-test-"));
  endpoint = await startPermissionEndpoint(new PermissionBroker());
  await writeFile(join(dir, "page.html"), PAGE);
  await writeFile(join(dir, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "../../../test/fakes/fake-claude.mjs")}" "$@"\n`);
  await chmod(join(dir, "claude"), 0o755);
  vi.stubEnv("FAKE_ARTIFACT", join(dir, "page.html"));
  vi.stubEnv("FAKE_ARGS_OUT", join(dir, "args"));
  vi.stubEnv("FAKE_ARTIFACT_AFTER", join(dir, "after"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await endpoint.close();
  await rm(dir, { recursive: true, force: true });
});

const read = (as: string, confirm = vi.fn(async () => true), timeoutMs?: number) => {
  vi.stubEnv("FAKE_ARTIFACT_AS", as);
  return readArtifactLink(LINK, { program: async () => join(dir, "claude"), endpoint, confirm, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
};

it.skipIf(process.platform === "win32")("gives the page byte for byte, asks nothing for the person's own, and ends the run there", async () => {
  const confirm = vi.fn(async () => true);
  expect(await read("own", confirm)).toEqual({ ok: true, html: PAGE });
  expect(confirm).not.toHaveBeenCalled();
  const { args } = JSON.parse(await readFile(join(dir, "args"), "utf8")) as { args: string[] };
  // One tool, no settings file, no server but Lobby's question, and the link never on the command line.
  expect(args[args.indexOf("--tools") + 1]).toBe("Artifact");
  expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
  expect(args).toContain("--strict-mcp-config");
  expect(args.join(" ")).not.toContain("claude.ai");
  await new Promise((r) => setTimeout(r, 600));
  expect(existsSync(join(dir, "after"))).toBe(false);
});

it.skipIf(process.platform === "win32")("passes on the question about an artifact someone else made, and the answer", async () => {
  const yes = vi.fn(async () => true);
  expect(await read("foreign", yes)).toEqual({ ok: true, html: PAGE });
  expect(yes).toHaveBeenCalledExactlyOnceWith(LINK);
  expect(await read("foreign", vi.fn(async () => false))).toMatchObject({ ok: false, reason: expect.stringContaining("wasn't allowed") });
});

it.skipIf(process.platform === "win32")("says why it could not read, and lets no other call through", async () => {
  expect(await read("signed-out")).toMatchObject({ ok: false, reason: expect.stringContaining("/login") });
  expect(await read("no-tool")).toMatchObject({ ok: false, reason: expect.stringContaining("can't read artifacts") });
  expect(await read("slow", undefined, 700)).toMatchObject({ ok: false, reason: expect.stringContaining("too long") });
  const confirm = vi.fn(async () => true);
  expect(await read("other-call", confirm)).toMatchObject({ ok: false });
  expect(confirm).not.toHaveBeenCalled();
  expect(await readArtifactLink(LINK, { program: async () => null, endpoint, confirm })).toMatchObject({ ok: false, reason: expect.stringContaining("find Claude Code") });
});

it("takes a page only when its length and its closing tag agree", () => {
  const text = (page: string) => `about the <cowritten-artifact-html> tag\n<cowritten-artifact-html>\n${page}\n</cowritten-artifact-html>\n\nIMPORTANT`;
  expect(pageIn(text("<p>é</p>"), 9)).toBe("<p>é</p>");
  for (const bytes of [8, 10, 0, -1, 1.5, "9", undefined]) expect(pageIn(text("<p>é</p>"), bytes)).toBeUndefined();
  expect(pageIn("no page here", 4)).toBeUndefined();
});
