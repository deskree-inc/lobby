import { describe, expect, it } from "vitest";
import { ManifestError, parseManifest } from "./manifest";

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
    const m = parseManifest(with_({ author: "someone", extra: { a: 1 }, permissions: ["sessions", "camera", 7, "sessions"] }), DIR);
    expect(m.permissions).toEqual(["sessions"]);
    expect(Object.keys(m).sort()).toEqual(["description", "dir", "id", "name", "page", "permissions", "version", "widget"]);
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
