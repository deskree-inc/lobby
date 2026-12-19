import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseJsonc } from "./jsonc";
import { mcpFileInstaller } from "./mcp-file";

let root: string;
let file: string; // the harness's file, in a folder that does not exist yet
const bridge = "/made-up/Lobby support/lobby-bridge.sh";
const entry = { type: "stdio", command: bridge };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lobby-mcp-file-"));
  file = join(root, "harness", "mcp.json");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const installer = (name = "Grok Build", e: typeof entry | { command: string } = entry) => mcpFileInstaller({ name, file, entry: e });
const backup = () => `${file}.lobby-backup`;
const parsed = async () => JSON.parse(await readFile(file, "utf8"));
const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
// Windows keeps no POSIX modes, and Lobby gives no MCP installer there (ADR 0084).
async function expectMode(path: string, mode: number): Promise<void> {
  if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(mode);
}

describe("the MCP file installer", () => {
  it("with no file and no folder, install makes both and the file holds only Lobby's server, 0600", async () => {
    const lobby = installer();
    await lobby.install();
    expect(await parsed()).toEqual({ mcpServers: { lobby: entry } });
    await expectMode(file, 0o600);
    expect(existsSync(backup())).toBe(false);
    await lobby.remove();
    expect(await readFile(file, "utf8")).toBe("{\n}\n");
  });

  for (const [title, before] of [["with no bytes, as Antigravity makes it,", ""], ["of only white space", " \n\t\r\n"]]) {
    it(`a file ${title} counts as an empty one, and remove gives back its bytes`, async () => {
      await mkdir(join(root, "harness"));
      await writeFile(file, before);
      const lobby = installer("Antigravity", { command: bridge });
      await lobby.install();
      expect(await parsed()).toEqual({ mcpServers: { lobby: { command: bridge } } });
      expect(await readFile(backup(), "utf8")).toBe(before);
      await lobby.remove();
      expect(await readFile(file, "utf8")).toBe(before);
    });
  }

  it("a blank file that has since gained a comment or another server is never blanked by remove", async () => {
    await mkdir(join(root, "harness"));
    const edits: [(text: string) => string, string | Record<string, unknown>][] = [
      [(text) => `// mine\n${text}`, "// mine\n{\n}\n"],
      [(text) => text.replace(`"mcpServers": {`, `"mcpServers": {"alpha": {},`), { mcpServers: { alpha: {} } }],
    ];
    for (const [edit, after] of edits) {
      await rm(backup(), { force: true });
      await writeFile(file, "");
      const lobby = installer();
      await lobby.install();
      await writeFile(file, edit(await readFile(file, "utf8")));
      await lobby.remove();
      const text = await readFile(file, "utf8");
      if (typeof after === "string") expect(text).toBe(after);
      else expect(parseJsonc(text).value).toEqual(after);
    }
  });

  it("a file that is not UTF-8 text is never written, and the error says why", async () => {
    await mkdir(join(root, "harness"));
    const bytes = Buffer.concat([Buffer.from('{\n  // caf'), Buffer.from([0xe9]), Buffer.from('\n  "mcpServers": {}\n}\n')]);
    await writeFile(file, bytes);
    const sentence = `Grok Build's MCP file is not UTF-8 text, so Lobby left it as it is: ${file}`;
    await expect(installer().install()).rejects.toThrow(new Error(sentence));
    await expect(installer().remove()).rejects.toThrow(new Error(sentence));
    expect((await readFile(file)).equals(bytes)).toBe(true);
    expect(existsSync(backup())).toBe(false);
  });

  it("a file that starts with a byte order mark is never written, and the error says so", async () => {
    await mkdir(join(root, "harness"));
    for (const text of [`\uFEFF${pretty({ mcpServers: {} })}`, "\uFEFF"]) {
      await writeFile(file, text);
      const sentence = `Grok Build's MCP file starts with a byte order mark, so Lobby left it as it is: ${file}`;
      await expect(installer().install()).rejects.toThrow(new Error(sentence));
      await expect(installer().remove()).rejects.toThrow(new Error(sentence));
      expect(await readFile(file, "utf8")).toBe(text);
      expect(existsSync(backup())).toBe(false);
    }
  });

  it("keeps every other server and key, backs the file up once, and remove gives back the file as it was", async () => {
    await mkdir(join(root, "harness"));
    const before = pretty({ mcpServers: { alpha: { command: "/usr/bin/true", args: ["a"] }, beta: { url: "http://127.0.0.1:1/x" } }, other: { keep: [1, 2] } });
    await writeFile(file, before, { mode: 0o644 });
    const lobby = installer();
    await lobby.install();
    const during = await parsed();
    expect(during.mcpServers).toEqual({ alpha: { command: "/usr/bin/true", args: ["a"] }, beta: { url: "http://127.0.0.1:1/x" }, lobby: entry });
    expect(during.other).toEqual({ keep: [1, 2] });
    await expectMode(file, 0o644);
    expect(await readFile(backup(), "utf8")).toBe(before);
    await expectMode(backup(), 0o600);

    await lobby.remove();
    expect(await readFile(file, "utf8")).toBe(await readFile(backup(), "utf8"));
    // A second round keeps the first backup: it is the file before Lobby ever changed it.
    await writeFile(file, pretty({ mcpServers: { gamma: { command: "/bin/cat" } } }));
    await lobby.install();
    expect(await readFile(backup(), "utf8")).toBe(before);
  });

  it("an empty mcpServers that was there before stays after remove", async () => {
    await mkdir(join(root, "harness"));
    await writeFile(file, pretty({ mcpServers: {} }));
    const lobby = installer();
    await lobby.install();
    await lobby.remove();
    expect(await parsed()).toEqual({ mcpServers: {} });
  });

  it("a lobby server of someone else's is refused and left as it was, by install and by remove", async () => {
    await mkdir(join(root, "harness"));
    const text = pretty({ mcpServers: { lobby: { type: "stdio", command: "/usr/local/bin/other-lobby" } } });
    await writeFile(file, text);
    const lobby = installer();
    await expect(lobby.install()).rejects.toThrow(
      new Error("Grok Build already has an MCP server named lobby that is not Lobby's, so Lobby left it as it is."),
    );
    await lobby.remove();
    expect(await readFile(file, "utf8")).toBe(text);
    expect(existsSync(backup())).toBe(false);
  });

  it("a file that is not JSON, even allowing comments, is never written, and the error says why", async () => {
    await mkdir(join(root, "harness"));
    for (const text of ["not json", "[1, 2]", '{"a": 1 /* open', '{"a": 1,, "b": 2}', '{, "a": 1}', '{"a": [,]}', '{"a": 1} // ok\n}']) {
      await writeFile(file, text);
      const lobby = installer();
      const sentence = `Grok Build's MCP file is not valid JSON, so Lobby left it as it is: ${file}`;
      await expect(lobby.install()).rejects.toThrow(new Error(sentence));
      await expect(lobby.remove()).rejects.toThrow(new Error(sentence));
      expect(await readFile(file, "utf8")).toBe(text);
      expect(existsSync(backup())).toBe(false);
    }
  });

  it("a file that names mcpServers or lobby twice is refused, by install and by remove", async () => {
    await mkdir(join(root, "harness"));
    const lobbyTwice = `{"mcpServers": {"lobby": ${JSON.stringify(entry)}, "lobby": ${JSON.stringify(entry)}}}`;
    for (const [text, key] of [['{"mcpServers": {}, "mcpServers": {}}', "mcpServers"], [lobbyTwice, "lobby"]]) {
      await writeFile(file, text);
      const sentence = `Grok Build's MCP file names ${key} twice, so Lobby left it as it is: ${file}`;
      await expect(installer().install()).rejects.toThrow(new Error(sentence));
      await expect(installer().remove()).rejects.toThrow(new Error(sentence));
      expect(await readFile(file, "utf8")).toBe(text);
      expect(existsSync(backup())).toBe(false);
    }
  });

  // Install puts in only Lobby's member; remove gives back every byte. Each fixture is made up.
  const fixtures: [string, string][] = [
    ["a commented-out server first in mcpServers",
      '{\n  "mcpServers": {\n    // "old-server": {\n    //   "command": "/usr/bin/old"\n    // },\n    "alpha": {\n      "command": "/bin/cat"\n    }\n  }\n}\n'],
    ["only commented-out servers", '{\n  "mcpServers": {\n    // "old": {"command": "/bin/old"}\n  }\n}\n'],
    ["comments before, inside and after mcpServers",
      '// mine\n/* block\n   comment */\n{\n  // before\n  "mcpServers": { // on the brace line\n    "alpha": {"command": "/bin/cat"} /* after */\n  }, // after the list\n  "other": 1\n}\n// the end'],
    ["trailing commas", '{\n  "mcpServers": {\n    "alpha": {"args": [1, 2,],},\n  },\n}\n'],
    ["CRLF line endings", '{\r\n  "mcpServers": {\r\n    "alpha": {"command": "/bin/cat"}\r\n  }\r\n}\r\n'],
    ["tabs", '{\n\t"mcpServers": {\n\t\t"alpha": {"command": "/bin/cat"}\n\t}\n}\n'],
    ["an empty mcpServers that spans lines, indented with tabs", '{\n\t"mcpServers": {\n\t}\n}\n'],
    ["an empty object", "{}"],
    ["an empty object across lines", "{\n}\n"],
    ["no mcpServers, other keys", '{\n    "theme": "dark",\n    "n": [1, {"a": null}]\n}\n'],
    ["mcpServers on one line", '{"mcpServers":{}}'],
    ["members on the brace's line", '{"mcpServers": {"alpha": {"command": "/bin/cat"}, "beta": {}}}'],
    ["strings that look like comments, braces and commas",
      '{\n  "mcpServers": {\n    "a//b": {"command": "/x//y", "args": ["/*", "*/", "{", "}", ",", "\\"quoted\\" // still a string", "\\\\"]}\n  },\n  "url": "http://127.0.0.1:1/*x*/"\n}\n'],
    ["a key spelled with an escape", '{\n  "mcp\\u0053ervers": {\n    "alpha": {}\n  }\n}\n'],
  ];

  for (const [title, before] of fixtures) {
    it(`with ${title}, install adds only Lobby's entry and remove gives back the same bytes`, async () => {
      await mkdir(join(root, "harness"), { recursive: true });
      await writeFile(file, before);
      const lobby = installer();
      await lobby.install();
      const value = parseJsonc(before).value as Record<string, Record<string, unknown>>;
      expect(parseJsonc(await readFile(file, "utf8")).value).toEqual({ ...value, mcpServers: { ...value.mcpServers, lobby: entry } });
      await lobby.remove();
      expect(await readFile(file, "utf8")).toBe(before);
    });
  }

  it("puts Lobby's line first, indented like the first server, with the person's comment kept as it was", async () => {
    await mkdir(join(root, "harness"));
    await writeFile(file, '{\n  "mcpServers": {\n    // "old": {},\n    "alpha": {}\n  }\n}\n');
    await installer().install();
    expect(await readFile(file, "utf8")).toBe(`{\n  "mcpServers": {\n    "lobby": ${JSON.stringify(entry)},\n    // "old": {},\n    "alpha": {}\n  }\n}\n`);
  });

  it("an mcpServers Lobby added stays when the person has since put a comment in it", async () => {
    await mkdir(join(root, "harness"));
    await writeFile(file, "{}");
    const lobby = installer();
    await lobby.install();
    const text = await readFile(file, "utf8");
    await writeFile(file, text.replace("}}", "} // mine\n}"));
    await lobby.remove();
    expect(await readFile(file, "utf8")).toBe('{\n  "mcpServers": { // mine\n}}');
  });

  it("mcpServers that is not an object is refused", async () => {
    await mkdir(join(root, "harness"));
    await writeFile(file, pretty({ mcpServers: ["x"] }));
    await expect(installer().install()).rejects.toThrow("are not an object");
    expect(await parsed()).toEqual({ mcpServers: ["x"] });
  });

  it("a symlinked file is changed where it points, and stays a link", async () => {
    const real = join(root, "elsewhere", "mcp_config.json");
    await mkdir(join(root, "elsewhere"));
    await mkdir(join(root, "harness"));
    await writeFile(real, pretty({ mcpServers: { alpha: { command: "/bin/cat" } } }));
    await chmod(real, 0o640);
    await symlink(real, file);
    const lobby = installer();
    await lobby.install();
    expect((await lstat(file)).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await readFile(real, "utf8")).mcpServers.lobby).toEqual(entry);
    await expectMode(real, 0o640);
    await lobby.remove();
    expect((await lstat(file)).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await readFile(real, "utf8"))).toEqual({ mcpServers: { alpha: { command: "/bin/cat" } } });
  });

  it("install twice changes nothing the second time; plan names the file, the entry and the backup", async () => {
    const lobby = installer();
    await lobby.install();
    const first = await stat(file);
    await lobby.install();
    expect((await stat(file)).ino).toBe(first.ino);
    const plan = await lobby.plan();
    expect(plan.split("\n")[0]).toBe(`Lobby will add one MCP server, named lobby, in ${file}:`);
    expect(plan).toContain(`  "lobby": ${JSON.stringify(entry)}\n`);
    expect(plan).toContain(backup());
    expect(installer().byHand).toBe(`Lobby could not take its entry out of Grok Build. To take it out yourself, delete the server named lobby from ${file}`);
  });
});

describe("properties over generated JSONC files", () => {
  type Member = [key: string, value: unknown, comment: string | undefined];
  const comment = fc.constantFrom('// "old": {"command": "/x"},', '/* } , { " */', "// a // b /* c", "/* two\n   lines */");
  const members = fc.uniqueArray(
    fc.tuple(
      fc.string({ maxLength: 6 }).filter((k) => !["lobby", "mcpServers", "__proto__"].includes(k)),
      fc.jsonValue({ maxDepth: 2 }).map((v) => JSON.parse(JSON.stringify(v)) as unknown), // -0 is written as 0
      fc.option(comment, { nil: undefined }),
    ),
    { selector: ([k]) => k, maxLength: 4 },
  );
  const layout = fc.record({
    eol: fc.constantFrom("\n", "\r\n"),
    unit: fc.constantFrom("  ", "    ", "\t"),
    oneLine: fc.boolean(),
    trailing: fc.boolean(),
    last: fc.option(comment, { nil: undefined }),
  });
  type Layout = typeof layout extends fc.Arbitrary<infer L> ? L : never;

  // Each member's value is JSON text already; a comment goes before its member.
  function render(entries: [string, string, string | undefined][], depth: number, l: Layout): string {
    const comma = (i: number) => (i < entries.length - 1 || l.trailing ? "," : "");
    if (l.oneLine) {
      const inline = (c: string | undefined) => (c === undefined ? "" : c.startsWith("//") ? `/*${c}*/ ` : `${c} `);
      return `{${entries.map(([k, v, c], i) => `${inline(c)}${JSON.stringify(k)}: ${v}${comma(i)}`).join(" ")}${inline(l.last)}}`;
    }
    const pad = l.unit.repeat(depth + 1);
    const lines = entries.flatMap(([k, v, c], i) => [...(c === undefined ? [] : [pad + c]), `${pad}${JSON.stringify(k)}: ${v}${comma(i)}`]);
    return ["{", ...lines, ...(l.last === undefined ? [] : [pad + l.last]), `${l.unit.repeat(depth)}}`].join(l.eol);
  }

  const generated = fc.record({ servers: fc.option(members, { nil: undefined }), others: members, at: fc.nat(), l: layout })
    .map(({ servers, others, at, l }) => {
      const asText = (list: Member[]) => list.map(([k, v, c]): [string, string, string | undefined] => [k, JSON.stringify(v), c]);
      const top = asText(others);
      const value: Record<string, unknown> = Object.fromEntries(others.map(([k, v]) => [k, v]));
      if (servers !== undefined) {
        top.splice(at % (top.length + 1), 0, ["mcpServers", render(asText(servers), 1, l), undefined]);
        value.mcpServers = Object.fromEntries(servers.map(([k, v]) => [k, v]));
      }
      return { text: render(top, 0, l) + l.eol, value };
    });

  it("each file reads as the value it was made from; install adds only Lobby's entry; remove gives back every byte", async () => {
    await mkdir(join(root, "harness"));
    await fc.assert(fc.asyncProperty(generated, async ({ text, value }) => {
      // The backup is first-time-only, and each run is a first time.
      await rm(backup(), { force: true });
      await writeFile(file, text);
      expect(parseJsonc(text).value).toEqual(value);
      const lobby = installer();
      await lobby.install();
      expect(parseJsonc(await readFile(file, "utf8")).value).toEqual({ ...value, mcpServers: { ...(value.mcpServers as object), lobby: entry } });
      await lobby.remove();
      expect(await readFile(file, "utf8")).toBe(text);
    }));
  }, 30_000);
});
