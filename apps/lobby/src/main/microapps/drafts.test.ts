import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDrafts, type Drafts } from "./drafts";
import { expectMode } from "../../../test/mode";

const here = dirname(fileURLToPath(import.meta.url));
// The repository's own template and guide, read only.
const TEMPLATE = join(here, "../../../../../templates/microapp");
const GUIDE = join(here, "../../../../../docs/microapps/guide.md");
const DRAFT_NAME = /^[1-9][0-9]{0,8}$/;

let dir: string;        // Lobby's own folder
let outside: string;    // beside it, never inside
let drafts: Drafts;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lobby-drafts-"));
  outside = await mkdtemp(join(tmpdir(), "lobby-drafts-outside-"));
  drafts = createDrafts({ dir, templateDir: TEMPLATE, guideFile: GUIDE });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

// Every file under folder, whatever its depth, following no link: a link is listed as itself.
async function filesUnder(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...(await filesUnder(path)));
    else found.push(path);
  }
  return found.sort();
}

const entries = async (folder: string): Promise<string[]> => (await readdir(folder).catch(() => [] as string[])).sort();
const modeOf = async (path: string) => (await stat(path)).mode & 0o777;

describe("drafts", () => {
  it("newFolder makes a folder holding the template and the guide", async () => {
    const first = await drafts.newFolder();
    expect(first.draft).toMatch(DRAFT_NAME);
    expect(first.path).toBe(join(dir, "drafts", first.draft));
    const template = (await filesUnder(TEMPLATE)).map((f) => relative(TEMPLATE, f));
    expect(template.length).toBeGreaterThan(0);
    expect((await filesUnder(first.path)).map((f) => relative(first.path, f))).toEqual([...template, "guide.md"].sort());
    for (const name of template) expect(await readFile(join(first.path, name))).toEqual(await readFile(join(TEMPLATE, name)));
    expect(await readFile(join(first.path, "guide.md"))).toEqual(await readFile(GUIDE));
    expect(first.guide).toBe(await readFile(GUIDE, "utf8"));

    expectMode({ mode: await modeOf(join(dir, "drafts")) }, 0o700);
    expectMode({ mode: await modeOf(first.path) }, 0o700);
    for (const file of await filesUnder(first.path)) expectMode({ mode: await modeOf(file) }, 0o600);

    const second = await drafts.newFolder();
    expect(second.draft).toMatch(DRAFT_NAME);
    expect(second.draft).not.toBe(first.draft);
    expect(second.path).toBe(join(dir, "drafts", second.draft));
    expect(await entries(join(dir, "drafts"))).toEqual([first.draft, second.draft].sort());
  });

  it("a draft number is not reused after its folder went", async () => {
    expect((await drafts.newFolder()).draft).toBe("1");
    expect((await drafts.newFolder()).draft).toBe("2");
    await rm(join(dir, "drafts", "2"), { recursive: true });
    expect(await entries(join(dir, "drafts"))).toEqual(["1"]);
    expect((await drafts.newFolder()).draft).toBe("3");
  });

  it("newFolder's errors are Lobby's words, with no path and no error code", async () => {
    const missing = join(outside, "no-template");
    const broken = createDrafts({ dir, templateDir: missing, guideFile: GUIDE });
    const error = await broken.newFolder().then(() => undefined, (e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error!.message).not.toBe("");
    for (const text of [dir, outside, missing, "ENOENT"]) expect(error!.message).not.toContain(text);
    // The half-made folder is gone.
    expect(await entries(join(dir, "drafts"))).toEqual([]);
  });
});
