import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ManifestError, exposedToolName, isAllowedDomain, parseManifest, permissionsOf } from "./manifest";

// Never read: parseManifest does not touch the disk, so a folder that does not exist is fine.
const DIR = "no-such-folder/both";

const base = {
  id: "both", name: "Both", version: "1.0.0", description: "A fixture.",
  page: "page.html", widget: { file: "widget.html", sizes: ["medium", "large"] }, permissions: ["sessions"],
};

const with_ = (patch: Record<string, unknown>) => ({ ...base, ...patch });
const without = (...keys: string[]) => Object.fromEntries(Object.entries(base).filter(([k]) => !keys.includes(k)));

describe("manifest", () => {
  it("a manifest with a page and a widget is read", () => {
    const m = parseManifest({ ...base, icon: "icon.svg" }, DIR);
    expect(m).toEqual({
      id: "both", name: "Both", version: "1.0.0", description: "A fixture.", icon: "icon.svg",
      page: "page.html", widget: { file: "widget.html", sizes: ["medium", "large"] }, permissions: ["sessions"], dir: DIR,
    });
  });

  it("unknown fields and unknown permissions are ignored", () => {
    const m = parseManifest(with_({ author: "someone", extra: { a: 1 }, permissions: ["sessions", "telepathy", "camera", 7, "sessions"] }), DIR);
    expect(m.permissions).toEqual(["sessions"]);
    expect(Object.keys(m).sort()).toEqual(["declared", "description", "dir", "id", "name", "page", "permissions", "version", "widget"]);
    expect(m.declared).toEqual(["camera"]);
  });

  it("neither a page nor a widget is refused", () => {
    expect(() => parseManifest(without("page", "widget"), DIR)).toThrow(ManifestError);
  });

  it("an id with a dot, a slash, an upper-case letter or 41 characters is refused", () => {
    for (const id of ["a.b", "a/b", "Both", "a".repeat(41), "", "-both", 7, undefined]) {
      expect(() => parseManifest(with_({ id }), DIR), String(id)).toThrow(ManifestError);
    }
    expect(parseManifest(with_({ id: "a".repeat(40) }), DIR).id).toBe("a".repeat(40));
    expect(parseManifest(with_({ id: "0-a" }), DIR).id).toBe("0-a");
  });

  it("a file that is absolute, or climbs out with .., is refused", () => {
    const bad = ["/etc/passwd", "../outside.html", "a/../../b", "a/../b", "..", "", ".", "./", "a/", "a\\b", "a\0b"];
    for (const file of bad) {
      expect(() => parseManifest(with_({ page: file }), DIR), JSON.stringify(file)).toThrow(ManifestError);
      expect(() => parseManifest(with_({ icon: file }), DIR), JSON.stringify(file)).toThrow(ManifestError);
      expect(() => parseManifest(with_({ widget: { file, sizes: ["small"] } }), DIR), JSON.stringify(file)).toThrow(ManifestError);
    }
    const good = parseManifest(with_({ page: "pages/main.html", icon: "./icon.svg", widget: { file: "widget.html", sizes: ["small"] } }), DIR);
    expect(good.page).toBe("pages/main.html");
    expect(good.icon).toBe("./icon.svg");
    expect(good.widget?.file).toBe("widget.html");
  });

  it("a size outside small, medium and large is refused", () => {
    for (const sizes of [["huge"], ["small", "tiny"], ["Small"], [1]]) {
      expect(() => parseManifest(with_({ widget: { file: "widget.html", sizes } }), DIR), JSON.stringify(sizes)).toThrow(ManifestError);
    }
  });

  it("JSON that is an array, a string or null is refused", () => {
    for (const json of [[], [base], "both", null, 3, true, undefined]) {
      expect(() => parseManifest(json, DIR), JSON.stringify(json)).toThrow(ManifestError);
    }
  });

  it("name, version and description must be strings, and name must not be empty", () => {
    for (const patch of [{ name: "" }, { name: 1 }, { version: 1 }, { description: null }]) {
      expect(() => parseManifest(with_(patch), DIR), JSON.stringify(patch)).toThrow(ManifestError);
    }
    for (const key of ["name", "version", "description"]) {
      expect(() => parseManifest(without(key), DIR), key).toThrow(ManifestError);
    }
    expect(parseManifest(with_({ version: "", description: "" }), DIR).description).toBe("");
  });

  it("icon and page must be strings, and widget must be an object with a file and sizes", () => {
    for (const patch of [{ icon: 1 }, { page: null }, { page: ["page.html"] }]) {
      expect(() => parseManifest(with_(patch), DIR), JSON.stringify(patch)).toThrow(ManifestError);
    }
    for (const widget of [null, "widget.html", [], { sizes: ["small"] }, { file: "widget.html" }, { file: 1, sizes: ["small"] },
      { file: "widget.html", sizes: "small" }, { file: "widget.html", sizes: [] }, { file: "widget.html", sizes: ["small", "small"] }]) {
      expect(() => parseManifest(with_({ widget }), DIR), JSON.stringify(widget)).toThrow(ManifestError);
    }
  });

  it("the order of sizes is kept and an absent optional field is not a key", () => {
    const m = parseManifest(with_({ widget: { file: "w.html", sizes: ["large", "small", "medium"] } }), DIR);
    expect(m.widget?.sizes).toEqual(["large", "small", "medium"]);
    const pageOnly = parseManifest(without("widget"), DIR);
    expect("widget" in pageOnly).toBe(false);
    expect("icon" in pageOnly).toBe(false);
    const widgetOnly = parseManifest(without("page"), DIR);
    expect("page" in widgetOnly).toBe(false);
  });

  it("permissions that are absent are [], and permissions that are not an array are refused", () => {
    expect(parseManifest(without("permissions"), DIR).permissions).toEqual([]);
    for (const permissions of ["sessions", { sessions: true }, null]) {
      expect(() => parseManifest(with_({ permissions }), DIR), JSON.stringify(permissions)).toThrow(ManifestError);
    }
  });

  it("an error message names the field and holds no path", () => {
    const dir = "/etc/secret-folder";
    for (const patch of [{ id: "A" }, { page: "/etc/passwd" }, { widget: { file: "../x", sizes: ["small"] } }, { name: "" }]) {
      try {
        parseManifest(with_(patch), dir);
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(ManifestError);
        const message = (error as Error).message;
        expect(message).not.toContain(dir);
        expect(message).not.toContain("/");
        expect(message).toMatch(new RegExp(Object.keys(patch)[0]!));
      }
    }
  });
});

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../test/fixtures/microapps");
const readFixture = (id: string) => JSON.parse(readFileSync(join(fixtures, id, "lobby.json"), "utf8")) as unknown;

const addNote = {
  name: "add_note", description: "Adds a note.",
  inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 500 } }, required: ["text"] },
};
const tool = (patch: Record<string, unknown> = {}) => ({ ...addNote, ...patch });
const tools = (...list: unknown[]) => with_({ tools: list });

// A label of n characters, so each name fails for its length alone.
const label = (n: number) => "a".repeat(n);
const name253 = [label(63), label(63), label(63), `${label(60)}x`].join(".");
const name254 = [label(63), label(63), label(63), `${label(61)}x`].join(".");
const REFUSED_DOMAINS = [
  "localhost", "127.0.0.1", "[::1]", "::1", "*.example.com", "example.com:443", "example.com/x", "https://example.com",
  "exa mple.com", " example.com", "example.com;", "a.com; script-src *", "ex\"ample.com", "ex'ample.com", "ex`ample.com",
  "printer.local", "a.localhost", "a.internal", "a.test", name254,
  "", "com", "example.com.", ".example.com", "a..com", "Example.com", "ex_ample.com", "-a.com", "a-.com",
  `${label(64)}.com`, "10.0.0.1", "1.2.3.4.5", "a\0.com", "a\n.com",
  // The URL standard reads a last label of 0x and hex digits as a number, so each of these is an IPv4 address.
  "127.0.0.0x1", "0x7f.0x0.0x0.0x1", "10.0.0.0xa", "192.168.1.0x1", "169.254.169.0xfe", "a.0x", "a.0xg",
];

describe("the full manifest", () => {
  it("a manifest with every field is read, and permissionsOf lists sessions, agent-read, camera, shared-sessions, domain:api.example.com, uses:other-app and folder:0 in that order", () => {
    const dir = join(fixtures, "full-manifest");
    const m = parseManifest(readFixture("full-manifest"), dir);
    expect(m).toEqual({
      id: "full-manifest",
      name: "Full manifest",
      version: "1.0.0",
      description: "A fixture that uses every field of the manifest.",
      page: "page.html",
      permissions: ["sessions"],
      declared: ["agent-read", "camera", "shared-sessions"],
      network: ["api.example.com"],
      tools: [{
        name: "add_note", description: "Adds a note.",
        inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 500 } }, required: ["text"] },
      }],
      uses: [{ microapp: "other-app", tools: ["echo"] }],
      folders: [{ purpose: "the notes you want summarised", write: false }],
      ownSessionControls: true,
      later: { localProgram: "service/" },
      dir,
    });
    expect(permissionsOf(m)).toEqual(["sessions", "agent-read", "camera", "shared-sessions", "domain:api.example.com", "uses:other-app", "folder:0"]);
    expect(exposedToolName("full-manifest", "add_note")).toBe("full-manifest__add_note");
  });

  it("a manifest declaring sessions, camera and commands keeps permissions as sessions only and lists camera and commands under declared", () => {
    const m = parseManifest(with_({ permissions: ["sessions", "camera", "commands", "camera"] }), DIR);
    expect(m.permissions).toEqual(["sessions"]);
    expect(m.declared).toEqual(["camera", "commands"]);
    expect(permissionsOf(m)).toEqual(["sessions", "commands", "camera"]);

    // declared keeps the manifest's order; permissionsOf uses the fixed order whatever the manifest's was.
    const all = ["microphone", "commands", "sessions", "agent-act", "camera", "outside-tools", "agent-read"];
    const every = parseManifest(with_({
      permissions: all, folders: [{ purpose: "b", write: true }, { purpose: "a", write: false }],
      uses: [{ microapp: "zeta", tools: ["x"] }, { microapp: "alpha", tools: ["y"] }], network: ["b.example.com", "a.example.com"],
    }), DIR);
    expect(every.declared).toEqual(["microphone", "commands", "agent-act", "camera", "outside-tools", "agent-read"]);
    expect(permissionsOf(every)).toEqual([
      "sessions", "agent-read", "agent-act", "commands", "outside-tools", "camera", "microphone",
      "domain:b.example.com", "domain:a.example.com", "uses:zeta", "uses:alpha", "folder:0", "folder:1",
    ]);
    const none = parseManifest(with_({ permissions: ["camera"] }), DIR);
    expect(none.permissions).toEqual([]);
    expect(permissionsOf(none)).toEqual(["camera"]);
  });

  it("a manifest with sharedSessions true declares shared-sessions", () => {
    const m = parseManifest(with_({ permissions: ["camera", "sessions"], sharedSessions: true }), DIR);
    expect(m.declared).toEqual(["camera", "shared-sessions"]);
    expect("later" in m).toBe(false);
    const alone = parseManifest({ ...without("permissions"), sharedSessions: true }, DIR);
    expect(alone.declared).toEqual(["shared-sessions"]);
    expect(permissionsOf(alone)).toEqual(["shared-sessions"]);

    // The permissions list never declares it: only the sharedSessions field does.
    const listed = parseManifest(with_({ permissions: ["shared-sessions"] }), DIR);
    expect("declared" in listed).toBe(false);
    expect(permissionsOf(listed)).toEqual([]);
    expect(parseManifest(with_({ permissions: ["shared-sessions", "camera"] }), DIR).declared).toEqual(["camera"]);
    for (const sharedSessions of [false, "true", 1, null]) {
      expect(() => parseManifest(with_({ sharedSessions }), DIR), String(sharedSessions)).toThrow("\"sharedSessions\" in lobby.json can only be true.");
    }
  });

  it("sessionControls \"page\" says the page shows its session's controls, and only beside sharedSessions", () => {
    expect(parseManifest(with_({ sharedSessions: true, sessionControls: "page" }), DIR).ownSessionControls).toBe(true);
    expect("ownSessionControls" in parseManifest(with_({ sharedSessions: true }), DIR)).toBe(false);
    for (const sessionControls of ["bar", true, 1, null]) {
      expect(() => parseManifest(with_({ sharedSessions: true, sessionControls }), DIR), String(sessionControls)).toThrow("\"sessionControls\" in lobby.json can only be \"page\".");
    }
    expect(() => parseManifest(with_({ sessionControls: "page" }), DIR)).toThrow("\"sessionControls\" in lobby.json needs \"sharedSessions\": true.");
  });

  it("permissionsOf lists shared-sessions after microphone", () => {
    const m = parseManifest(with_({
      permissions: ["microphone", "sessions", "camera"], sharedSessions: true,
      network: ["a.example.com"], uses: [{ microapp: "zeta", tools: ["x"] }], folders: [{ purpose: "a", write: false }],
    }), DIR);
    expect(permissionsOf(m)).toEqual([
      "sessions", "camera", "microphone", "shared-sessions", "domain:a.example.com", "uses:zeta", "folder:0",
    ]);
  });

  it("a tool without an inputSchema is refused", () => {
    const { inputSchema: _, ...bare } = addNote;
    for (const t of [bare, tool({ inputSchema: undefined }), tool({ inputSchema: null }), tool({ inputSchema: { type: "string" } }),
      tool({ inputSchema: { type: "object" } }), tool({ inputSchema: { type: "object", properties: {}, pattern: "x" } })]) {
      expect(() => parseManifest(tools(t), DIR), JSON.stringify(t)).toThrow(ManifestError);
    }
    for (const list of ["add_note", { 0: addNote }, null]) {
      expect(() => parseManifest(with_({ tools: list }), DIR), JSON.stringify(list)).toThrow(ManifestError);
    }
    for (const t of [null, "add_note", [addNote], tool({ name: undefined }), tool({ description: undefined }), tool({ description: 1 })]) {
      expect(() => parseManifest(tools(t), DIR), JSON.stringify(t)).toThrow(ManifestError);
    }
    // Unknown keys of a tool are ignored and not kept.
    const m = parseManifest(tools(tool({ title: "Add", handler: "x" })), DIR);
    expect(m.tools).toEqual([addNote]);
  });

  it("a tool description of 0 or 501 characters is refused, and 500 characters of any text are kept as written", () => {
    for (const description of ["", "a".repeat(501)]) {
      expect(() => parseManifest(tools(tool({ description })), DIR), String(description.length)).toThrow(ManifestError);
    }
    expect(parseManifest(tools(tool({ description: "a".repeat(500) })), DIR).tools?.[0]?.description).toBe("a".repeat(500));
    const verbatim = "Says \"hi\" and 'bye', costs $5, runs `echo hi`\nthen ${x} </script>";
    expect(parseManifest(tools(tool({ description: verbatim })), DIR).tools?.[0]?.description).toBe(verbatim);
  });

  it("a tool name with an upper-case letter, a hyphen or 33 characters is refused", () => {
    for (const name of ["Add_note", "add-note", `a${"b".repeat(32)}`, "", "1note", "_note", "add note", "add.note", 7, null]) {
      expect(() => parseManifest(tools(tool({ name })), DIR), JSON.stringify(name)).toThrow(ManifestError);
    }
    const name32 = `a${"b".repeat(31)}`;
    expect(parseManifest(tools(tool({ name: name32 })), DIR).tools?.[0]?.name).toBe(name32);
    expect(parseManifest(tools(tool({ name: "a" })), DIR).tools?.[0]?.name).toBe("a");
  });

  it("two tools with one name are refused", () => {
    expect(() => parseManifest(tools(tool(), tool({ description: "Another." })), DIR)).toThrow(ManifestError);
    expect(parseManifest(tools(tool(), tool({ name: "add_notes" })), DIR).tools?.map((t) => t.name)).toEqual(["add_note", "add_notes"]);
  });

  it("an id of 40 characters with a tool name of 11 is refused", () => {
    const id = "a".repeat(40);
    expect(() => parseManifest(with_({ id, tools: [tool({ name: "b".repeat(11) })] }), DIR)).toThrow(ManifestError);
    const m = parseManifest(with_({ id, tools: [tool({ name: "b".repeat(10) })] }), DIR);
    expect(m.tools?.[0]?.name).toBe("b".repeat(10));
    expect(exposedToolName(id, "b".repeat(10))).toHaveLength(52);
  });

  it("a uses entry naming the manifest's own id is refused", () => {
    expect(() => parseManifest(with_({ uses: [{ microapp: "both", tools: ["echo"] }] }), DIR)).toThrow(ManifestError);
    expect(() => parseManifest(with_({ id: "other-app", uses: [{ microapp: "other-app", tools: ["echo"] }] }), DIR)).toThrow(ManifestError);
    expect(parseManifest(with_({ uses: [{ microapp: "other-app", tools: ["echo"] }] }), DIR).uses).toEqual([{ microapp: "other-app", tools: ["echo"] }]);
  });

  it("a uses entry that is not an object, names a bad id or a microapp twice, or lists no tool or a bad tool name is refused", () => {
    const refused = [
      "other-app", { microapp: "other-app", tools: ["echo"] }, [null], ["other-app"], [{ microapp: "Other", tools: ["echo"] }],
      [{ microapp: "a/b", tools: ["echo"] }], [{ tools: ["echo"] }], [{ microapp: "other-app" }], [{ microapp: "other-app", tools: [] }],
      [{ microapp: "other-app", tools: "echo" }], [{ microapp: "other-app", tools: ["Echo"] }], [{ microapp: "other-app", tools: [1] }],
      [{ microapp: "other-app", tools: ["echo"] }, { microapp: "other-app", tools: ["ping"] }],
    ];
    for (const uses of refused) {
      expect(() => parseManifest(with_({ uses }), DIR), JSON.stringify(uses)).toThrow(ManifestError);
    }
    const m = parseManifest(with_({ uses: [{ microapp: "a", tools: ["x", "y"], note: "ignored" }, { microapp: "b", tools: ["x"] }] }), DIR);
    expect(m.uses).toEqual([{ microapp: "a", tools: ["x", "y"] }, { microapp: "b", tools: ["x"] }]);
  });

  it("sharedSessions that is not true, a service outside the folder, six folders and a folder purpose of 201 characters are each refused", () => {
    for (const sharedSessions of [false, "yes", "true", 1, null, {}]) {
      expect(() => parseManifest(with_({ sharedSessions }), DIR), JSON.stringify(sharedSessions)).toThrow(ManifestError);
    }
    for (const service of ["../x", "/x", "a/../../x", "a/..", "..", "", ".", "./", "a\\b", "a\0b", 7, null]) {
      expect(() => parseManifest(with_({ service }), DIR), JSON.stringify(service)).toThrow(ManifestError);
    }
    const folder = { purpose: "the notes", write: false };
    expect(() => parseManifest(with_({ folders: Array(6).fill(folder) }), DIR)).toThrow(ManifestError);
    expect(() => parseManifest(with_({ folders: [{ purpose: "a".repeat(201), write: false }] }), DIR)).toThrow(ManifestError);
    for (const folders of ["x", { 0: folder }, [null], [{ purpose: "", write: false }], [{ purpose: 1, write: false }],
      [{ write: false }], [{ purpose: "a" }], [{ purpose: "a", write: "false" }], [{ purpose: "a", write: 0 }]]) {
      expect(() => parseManifest(with_({ folders }), DIR), JSON.stringify(folders)).toThrow(ManifestError);
    }

    const shared = parseManifest(with_({ sharedSessions: true }), DIR);
    expect("later" in shared).toBe(false);
    expect(shared.declared).toEqual(["shared-sessions"]);
    for (const service of ["service", "service/", "a/b/", "./service"]) {
      expect(parseManifest(with_({ service }), DIR).later, service).toEqual({ localProgram: service });
    }
    const five = parseManifest(with_({ folders: [...Array(4).fill(folder), { purpose: " a".repeat(100), write: true, extra: 1 }] }), DIR);
    expect(five.folders).toHaveLength(5);
    expect(five.folders?.[4]).toEqual({ purpose: " a".repeat(100), write: true });
  });

  it("events: a list of names is read; a bad name, a repeat or more than 16 is refused (ADR 0068)", () => {
    expect(parseManifest(with_({ events: ["note-added", "closed_2"] }), DIR).events).toEqual(["note-added", "closed_2"]);
    expect(parseManifest(with_({ events: [] }), DIR).events).toBeUndefined();
    for (const events of ["x", ["Note"], ["a", "a"], [""], [7], ["-a"], Array.from({ length: 17 }, (_, i) => `e${i}`)]) {
      expect(() => parseManifest(with_({ events }), DIR), JSON.stringify(events)).toThrow(ManifestError);
    }
  });

  it("a uses entry may hear events, with or without tools; one with neither is refused (ADR 0068)", () => {
    expect(parseManifest(with_({ uses: [{ microapp: "a", events: ["note-added"] }] }), DIR).uses).toEqual([{ microapp: "a", tools: [], events: ["note-added"] }]);
    expect(parseManifest(with_({ uses: [{ microapp: "a", tools: ["x"], events: ["e", "e"] }] }), DIR).uses).toEqual([{ microapp: "a", tools: ["x"], events: ["e"] }]);
    for (const u of [{ microapp: "a" }, { microapp: "a", tools: [], events: [] }, { microapp: "a", events: ["Bad"] }, { microapp: "a", events: "e" }]) {
      expect(() => parseManifest(with_({ uses: [u] }), DIR), JSON.stringify(u)).toThrow(ManifestError);
    }
  });

  it("a tool may say it waits for the person; waits is only true (ADR 0068)", () => {
    const tool = { name: "ask", description: "Asks.", inputSchema: { type: "object", properties: {} } };
    expect(parseManifest(with_({ tools: [{ ...tool, waits: true }] }), DIR).tools?.[0]?.waits).toBe(true);
    expect(parseManifest(with_({ tools: [tool] }), DIR).tools?.[0]).not.toHaveProperty("waits");
    expect(() => parseManifest(with_({ tools: [{ ...tool, waits: "yes" }] }), DIR)).toThrow(ManifestError);
  });

  it("an empty tools, uses, network or folders list gives no key", () => {
    const m = parseManifest(with_({ tools: [], uses: [], network: [], folders: [] }), DIR);
    for (const key of ["tools", "uses", "network", "folders", "later", "declared"]) expect(key in m, key).toBe(false);
  });

  it("Task 23's fixture manifests read to objects with exactly the keys they had", () => {
    const keys: Record<string, string[]> = {
      "both": ["description", "dir", "icon", "id", "name", "page", "permissions", "version", "widget"],
      "intruder": ["description", "dir", "id", "name", "permissions", "version", "widget"],
      "keeps-state": ["description", "dir", "id", "name", "page", "permissions", "version"],
      "page-only": ["description", "dir", "id", "name", "page", "permissions", "version"],
      "sessions-probe": ["description", "dir", "icon", "id", "name", "permissions", "version", "widget"],
      "widget-only": ["description", "dir", "id", "name", "permissions", "version", "widget"],
    };
    for (const [id, expected] of Object.entries(keys)) {
      const m = parseManifest(readFixture(id), join(fixtures, id));
      expect(Object.keys(m).sort(), id).toEqual(expected);
      for (const key of ["declared", "tools", "uses", "network", "folders", "later"]) expect(key in m, `${id} ${key}`).toBe(false);
    }
  });

  it("an unknown permission such as telepathy is still ignored", () => {
    const m = parseManifest(with_({ permissions: ["sessions", "telepathy"] }), DIR);
    expect(m.permissions).toEqual(["sessions"]);
    expect("declared" in m).toBe(false);
    expect(permissionsOf(m)).toEqual(["sessions"]);
    const only = parseManifest(with_({ permissions: ["telepathy", "Camera", "domain:a.com", 1, null] }), DIR);
    expect(only.permissions).toEqual([]);
    expect("declared" in only).toBe(false);
  });

  it("isAllowedDomain accepts api.example.com and refuses localhost, 127.0.0.1, [::1], *.example.com, example.com:443, example.com/x, a name with a space or a semicolon, printer.local and a name of 254 characters", () => {
    expect(isAllowedDomain("api.example.com")).toBe(true);
    expect(name253).toHaveLength(253);
    expect(isAllowedDomain(name253)).toBe(true);
    for (const host of ["example.com", "a.b.c.example.co", "x-1.example.io", "0a.com", `${label(63)}.com`, "a.b2c",
      "0x1.example.com", "123.example.com", "163.com", "a.x0"]) {
      expect(isAllowedDomain(host), host).toBe(true);
    }
    expect(name254).toHaveLength(254);
    for (const host of REFUSED_DOMAINS) expect(isAllowedDomain(host), JSON.stringify(host)).toBe(false);
    // It never throws, whatever it is given.
    for (const value of [undefined, null, 7, {}, ["a.com"], Symbol("a")]) {
      expect(isAllowedDomain(value as unknown as string), String(value)).toBe(false);
    }
  });

  it("a name isAllowedDomain accepts is never read by the URL parser as an IP address or another name", () => {
    const part = fc.stringMatching(/^[ax0f9-]{1,4}$/);
    fc.assert(fc.property(fc.array(part, { minLength: 2, maxLength: 4 }), (labels) => {
      const host = labels.join(".");
      if (isAllowedDomain(host)) expect(new URL(`https://${host}/`).hostname).toBe(host);
    }), { numRuns: 20_000 });
  });

  it("a tool whose inputSchema is nested deeper than the stack allows is refused with ManifestError naming the tool", () => {
    let inputSchema: unknown = { type: "string" };
    for (let i = 0; i < 20_000; i++) inputSchema = { type: "array", items: inputSchema };
    inputSchema = { type: "object", properties: { a: inputSchema } };
    expect(() => parseManifest(tools(tool({ inputSchema })), DIR)).toThrow(ManifestError);
    expect(() => parseManifest(tools(tool({ inputSchema })), DIR)).toThrow(/tool's inputSchema/);
  });

  it("a manifest whose tool schema breaks a limit is refused by parseManifest", () => {
    const secret = (n: number) => "secret".repeat(Math.ceil(n / 6)).slice(0, n);
    const cases: [unknown, string][] = [
      [{ type: "object", properties: { [secret(65)]: { type: "string" } } }, "64"],
      [{ type: "object", properties: { kind: { type: "string", enum: ["plain", secret(65)] } } }, "64"],
      [{ type: "object", properties: { text: { type: "string", description: secret(501) } } }, "500"],
    ];
    for (const [inputSchema, limit] of cases) {
      try {
        parseManifest(tools(tool({ inputSchema })), DIR);
        expect.unreachable(limit);
      } catch (error) {
        expect(error, limit).toBeInstanceOf(ManifestError);
        const message = (error as Error).message;
        expect(message, limit).toMatch(/tool's inputSchema/);
        expect(message, limit).toContain(limit);
        expect(message, limit).not.toContain("secret");
      }
    }
  });

  it("a manifest declaring any of those is refused", () => {
    for (const host of REFUSED_DOMAINS) {
      expect(() => parseManifest(with_({ network: [host] }), DIR), JSON.stringify(host)).toThrow(ManifestError);
    }
    for (const network of ["api.example.com", [1], ["api.example.com", "api.example.com"]]) {
      expect(() => parseManifest(with_({ network }), DIR), JSON.stringify(network)).toThrow(ManifestError);
    }
    expect(parseManifest(with_({ network: ["api.example.com", name253] }), DIR).network).toEqual(["api.example.com", name253]);
  });

  it("each new refusal names its field and never holds a path or the refused value", () => {
    const NAMED_AS: Record<string, string> = {
      tools: "tool", uses: "\"uses\"", network: "\"network\"", folders: "folder", sharedSessions: "\"sharedSessions\"", service: "\"service\"",
    };
    const dir = "/etc/secret-folder";
    const cases: [string, unknown, string][] = [
      ["tools", [tool({ name: "Secret_Name" })], "Secret_Name"],
      ["tools", [tool({ inputSchema: { type: "object", properties: { x: { type: "string", secretKeyword: 1 } } } })], "secretKeyword"],
      ["tools", [tool({ inputSchema: JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"}}}') })], "__proto__"],
      ["uses", [{ microapp: "Secret-App", tools: ["echo"] }], "Secret-App"],
      ["network", ["secret.example.com/etc/passwd"], "secret"],
      ["folders", [{ purpose: "secret ".repeat(40), write: false }], "secret"],
      ["sharedSessions", "secret", "secret"],
      ["service", "/etc/secret", "secret"],
    ];
    for (const [field, value, text] of cases) {
      try {
        parseManifest(with_({ [field]: value }), dir);
        expect.unreachable(field);
      } catch (error) {
        expect(error, field).toBeInstanceOf(ManifestError);
        const message = (error as Error).message;
        // Named in words: "A tool name", "A folder's purpose", "\"uses\"".
        expect(message, field).toContain(NAMED_AS[field]);
        expect(message, field).not.toContain("/");
        expect(message, field).not.toContain(text);
      }
    }
  });
});
