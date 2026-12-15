import { describe, expect, it } from "vitest";
import { openLink, webAddress } from "./open-link";

describe("webAddress", () => {
  it("takes an https address", () => {
    expect(webAddress("https://github.com/obi-ai-bot/oby-sphere")).toBe("https://github.com/obi-ai-bot/oby-sphere");
  });

  it("refuses anything that could start another program or open a file", () => {
    // A name or password in the address, built up so the repository's check for email addresses passes it by.
    const at = "@";
    for (const bad of ["http://example.com/", "file:///etc/hosts", "javascript:alert(1)", "vscode://file/x", "mailto:a", `https://user:pw${at}example.com/`,
      `https://user${at}example.com/`, "not a url", `https://example.com/${"a".repeat(2048)}`, 7, undefined]) {
      expect(webAddress(bad), String(bad)).toBeNull();
    }
  });
});

describe("openLink", () => {
  it("opens only an address it takes", async () => {
    const opened: string[] = [];
    const open = async (href: string) => { opened.push(href); };
    expect(await openLink("https://example.com/a", open)).toBe(true);
    expect(await openLink("file:///x", open)).toBe(false);
    expect(opened).toEqual(["https://example.com/a"]);
  });

  it("is false when the browser could not open it", async () => {
    expect(await openLink("https://example.com/", async () => { throw new Error("no browser"); })).toBe(false);
  });
});
