import { describe, expect, it } from "vitest";
import type { Microapp, PermissionKey, PermissionName } from "./manifest";
import { gateWords, importHeading, laterWords, mixWords, wordsFor } from "./words";

const MARKUP = `<b>Notes</b> & "more" $&`;
const MIX = " can be in a session with other people while it runs tasks that change files, or commands. What those people send it could steer that work.";

const app = (patch: Partial<Microapp> = {}): Microapp => ({
  id: "notes", name: "Notes", version: "1.0.0", description: "A fixture.", page: "page.html",
  permissions: [], dir: "no-such-folder/notes", ...patch,
});

const installed: Record<string, { name: string }> = { clock: { name: "Clock" }, odd: { name: MARKUP } };
const ctx = (patch: Partial<Microapp> = {}, cap?: number) => ({
  microapp: app(patch), lookup: (id: string) => installed[id], cap,
});

describe("permission words", () => {
  it("every PermissionName has words", () => {
    const expected: Record<PermissionName, [string, string]> = {
      sessions: ["See your agent sessions: their folders, titles and status, and the name of a tool that is waiting. Never what a tool was asked to do.", "strong"],
      "shared-sessions": ["Notes can open sessions that other people join, and join theirs. People in a session see what it sends them, and the relay sees your network address.", "strong"],
      "agent-read": ["Ask your agent to read and answer, in this microapp's own folder. Each task uses your plan.", "normal"],
      "agent-act": ["Ask your agent to change files and run commands in this microapp's own folder. Your harness still asks you before each change.", "strong"],
      commands: ["Run programs on this Mac without your agent. A program can do anything your account can. Lobby asks you before each one, unless you choose to always run it.", "strongest"],
      "outside-tools": ["Offer its tools to agent sessions you run outside Lobby. What its tools say is written by its author.", "strong"],
      camera: ["Use the camera, and it can send what it captures to other machines.", "strong"],
      microphone: ["Use the microphone, and it can send what it captures to other machines.", "strong"],
    };
    for (const [key, [text, weight]] of Object.entries(expected)) {
      expect(wordsFor(key as PermissionName, ctx())).toEqual({ key, text, weight });
    }
  });

  it("commands is the one strongest", () => {
    const keys: PermissionKey[] = [
      "sessions", "agent-read", "agent-act", "commands", "outside-tools", "camera", "microphone",
      "domain:example.com", "uses:clock", "folder:0",
    ];
    const c = ctx({ folders: [{ purpose: "Your notes", write: true }] });
    const strongest = keys.filter((k) => wordsFor(k, c).weight === "strongest");
    expect(strongest).toEqual(["commands"]);
  });

  it("a domain's words name the host", () => {
    expect(wordsFor("domain:api.example.com", ctx())).toEqual({
      key: "domain:api.example.com", text: "Connect to api.example.com.", weight: "normal",
    });
  });

  it("a folder's words hold its purpose and say read or read and change", () => {
    const c = ctx({ folders: [{ purpose: "Your photos", write: false }, { purpose: "Your notes", write: true }] });
    expect(wordsFor("folder:0", c)).toEqual({ key: "folder:0", text: "Read a folder you choose: Your photos.", weight: "strong" });
    expect(wordsFor("folder:1", c)).toEqual({ key: "folder:1", text: "Read and change a folder you choose: Your notes.", weight: "strong" });
    expect(() => wordsFor("folder:2", c)).toThrow(Error);
  });

  it("a uses key names the other microapp's name, or its id when it is not installed", () => {
    expect(wordsFor("uses:clock", ctx())).toEqual({ key: "uses:clock", text: `Use the tools of "Clock".`, weight: "normal" });
    expect(wordsFor("uses:weather", ctx())).toEqual({ key: "uses:weather", text: `Use the tools of "weather".`, weight: "normal" });
  });

  it("agent-read's words name the cap only when one is set", () => {
    expect(wordsFor("agent-read", ctx()).text).toBe("Ask your agent to read and answer, in this microapp's own folder. Each task uses your plan.");
    expect(wordsFor("agent-read", ctx({}, 20)).text)
      .toBe("Ask your agent to read and answer, in this microapp's own folder. Each task uses your plan. Up to 20 an hour.");
    expect(wordsFor("agent-act", ctx({}, 20)).text)
      .toBe("Ask your agent to change files and run commands in this microapp's own folder. Your harness still asks you before each change.");
  });

  it("the heading for a microapp that asks for nothing is the sentence of decision 4", () => {
    expect(importHeading({ name: "Notes" }, [])).toBe("Notes asks for nothing. It can show its page and keep its own notes.");
    expect(importHeading({ name: "Notes" }, ["camera"])).toBe("Notes was written by someone else. It asks for:");
  });

  it("gateWords gives a sentence for each code", () => {
    expect(gateWords("switched-off")).toBe("Agent tasks are switched off for this microapp");
    expect(gateWords("cap-reached", 20)).toBe("This microapp has started 20 agent tasks in the last hour");
    expect(gateWords("unreadable")).toBe("Lobby could not read its record of agent tasks. Set this microapp's cap again to go on.");
    expect(() => gateWords("cap-reached")).toThrow(Error);
  });

  it("a name holding markup comes back as the same characters", () => {
    expect(importHeading({ name: MARKUP }, [])).toBe(`<b>Notes</b> & "more" $& asks for nothing. It can show its page and keep its own notes.`);
    expect(importHeading({ name: MARKUP }, ["uses:odd"])).toBe(`<b>Notes</b> & "more" $& was written by someone else. It asks for:`);
    expect(wordsFor("uses:odd", ctx()).text).toBe(`Use the tools of "<b>Notes</b> & "more" $&".`);
    expect(wordsFor("folder:0", ctx({ folders: [{ purpose: MARKUP, write: false }] })).text)
      .toBe(`Read a folder you choose: <b>Notes</b> & "more" $&.`);
  });

  it("laterWords names a local program", () => {
    expect(laterWords(app({ later: { localProgram: "service" } }))).toEqual({
      localProgram: "Notes has a local program, which Lobby cannot run yet.",
    });
    expect(laterWords(app({ name: MARKUP, later: { localProgram: "service" } }))).toEqual({
      localProgram: `<b>Notes</b> & "more" $& has a local program, which Lobby cannot run yet.`,
    });
    expect(laterWords(app())).toEqual({});
  });

  it("laterWords no longer mentions shared sessions", () => {
    expect(laterWords(app({ declared: ["shared-sessions"] }))).toEqual({});
    expect(laterWords(app({ declared: ["shared-sessions"], later: { localProgram: "service" } }))).toEqual({
      localProgram: "Notes has a local program, which Lobby cannot run yet.",
    });
  });

  it("shared-sessions has the strong weight and names the relay and other people", () => {
    expect(wordsFor("shared-sessions", ctx())).toEqual({
      key: "shared-sessions",
      weight: "strong",
      text: "Notes can open sessions that other people join, and join theirs. People in a session see what it sends them, and the relay sees your network address.",
    });
    expect(wordsFor("shared-sessions", ctx({ name: MARKUP })).text).toBe(
      `<b>Notes</b> & "more" $& can open sessions that other people join, and join theirs. People in a session see what it sends them, and the relay sees your network address.`,
    );
  });

  it("a microapp asking for shared sessions with acting tasks or commands gets the combined warning", () => {
    const sentence = "Notes can be in a session with other people while it runs tasks that change files, or commands. What those people send it could steer that work.";
    expect(mixWords({ name: "Notes" }, ["agent-act", "shared-sessions"])).toBe(sentence);
    expect(mixWords({ name: "Notes" }, ["commands", "shared-sessions"])).toBe(sentence);
    expect(mixWords({ name: "Notes" }, ["agent-read", "agent-act", "commands", "shared-sessions", "domain:example.com"])).toBe(sentence);
    expect(mixWords({ name: MARKUP }, ["agent-act", "shared-sessions"])).toBe(`<b>Notes</b> & "more" $&${MIX}`);
  });

  it("shared sessions with agent-read alone gets none", () => {
    expect(mixWords({ name: "Notes" }, ["shared-sessions", "agent-read"])).toBeUndefined();
    expect(mixWords({ name: "Notes" }, ["agent-act", "commands"])).toBeUndefined();
  });
});
