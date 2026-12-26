import { describe, expect, it } from "vitest";
import type { Microapp, PermissionKey, PermissionName } from "./manifest";
import { gateWords, importHeading, laterWords, mixWords, wordsFor } from "./words";

const MARKUP = `<b>Notes</b> & "more" $&`;
const MIX = " could get it to change files or run commands.";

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
    const expected: Record<PermissionName, [string, string, string]> = {
      sessions: ["See your agent sessions", "See each session's folder, title and status.", "strong"],
      "shared-sessions": ["Shared sessions", "Start or join sessions with other people. They see what it sends and, unless you stay on the relay, your network address.", "strong"],
      "agent-read": ["Read files with your agent", "Your agent reads this app's folder and answers.", "normal"],
      "agent-act": ["Edit files with your agent", "Your agent edits files and runs commands in this app's folder.", "strong"],
      "agent-projects": ["Read your projects with your agent", "Your agent reads the project you click in this app and answers. It never changes it.", "strong"],
      commands: ["Run programs", "Run any program on this Mac as you.", "strongest"],
      servers: ["Start and stop local servers", "It starts and stops the dev servers in your projects.", "strong"],
      "outside-tools": ["Share tools with your agents", "Agent sessions outside Lobby can use this app's tools.", "strong"],
      camera: ["Use the camera", "It can send the video to other machines.", "strong"],
      microphone: ["Use the microphone", "It can send the audio to other machines.", "strong"],
      screen: ["Show your screen", "macOS asks which screen or window each time. It can send the picture to other machines.", "strong"],
      "peer-connections": ["Connect directly to other people", "It can send anything it has to any machine. Lobby can't see where.", "strong"],
      speech: ["Transcribe and speak", "Turns audio into text and text into a voice, on this Mac. One-time downloads: 270 MB and 170 MB.", "normal"],
      desk: ["Share your mouse and keyboard", "Use one mouse and keyboard, and what you copy, across computers you pair with a code. It never sees what you type.", "strong"],
      notifications: ["Show notifications", "It can show you notifications, even when it is not open.", "normal"],
      background: ["Run on its own", "Lobby opens it unseen every so often, even when you have not opened it.", "strong"],
    };
    for (const [key, [label, text, weight]] of Object.entries(expected)) {
      expect(wordsFor(key as PermissionName, ctx())).toEqual({ key, label, text, weight });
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
      key: "domain:api.example.com", label: "Connect to api.example.com", text: "Connect to api.example.com.", weight: "normal",
    });
  });

  it("a folder's words hold its purpose and say read or read and edit", () => {
    const c = ctx({ folders: [{ purpose: "Your photos", write: false }, { purpose: "Your notes", write: true }] });
    expect(wordsFor("folder:0", c)).toEqual({ key: "folder:0", label: "Read a folder", text: "You pick which one, for Your photos.", weight: "strong" });
    expect(wordsFor("folder:1", c)).toEqual({ key: "folder:1", label: "Read and edit a folder", text: "You pick which one, for Your notes.", weight: "strong" });
    expect(() => wordsFor("folder:2", c)).toThrow(Error);
  });

  it("a uses key names the other microapp's name, or its id when it is not installed", () => {
    expect(wordsFor("uses:clock", ctx())).toEqual({ key: "uses:clock", label: `Use the tools of "Clock"`, text: `Use the tools of "Clock".`, weight: "normal" });
    expect(wordsFor("uses:weather", ctx())).toEqual({ key: "uses:weather", label: `Use the tools of "weather"`, text: `Use the tools of "weather".`, weight: "normal" });
  });

  it("agent-read's words name the cap only when one is set", () => {
    expect(wordsFor("agent-read", ctx()).text).toBe("Your agent reads this app's folder and answers.");
    expect(wordsFor("agent-read", ctx({}, 20)).text)
      .toBe("Your agent reads this app's folder and answers. Up to 20 an hour.");
    expect(wordsFor("agent-act", ctx({}, 20)).text)
      .toBe("Your agent edits files and runs commands in this app's folder.");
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
      .toBe(`You pick which one, for <b>Notes</b> & "more" $&.`);
  });

  it("laterWords says a local program cannot run yet", () => {
    expect(laterWords(app({ later: { localProgram: "service" } }))).toEqual({ localProgram: "This app needs a local program, which Lobby can't run yet." });
    expect(laterWords(app())).toEqual({});
  });

  it("laterWords no longer mentions shared sessions", () => {
    expect(laterWords(app({ declared: ["shared-sessions"] }))).toEqual({});
    expect(laterWords(app({ declared: ["shared-sessions"], later: { localProgram: "service" } }))).toEqual({
      localProgram: "This app needs a local program, which Lobby can't run yet.",
    });
  });

  it("shared-sessions has the strong weight and names the relay and other people, without the name", () => {
    expect(wordsFor("shared-sessions", ctx())).toEqual({
      key: "shared-sessions",
      label: "Shared sessions",
      weight: "strong",
      text: "Start or join sessions with other people. They see what it sends and, unless you stay on the relay, your network address.",
    });
  });

  it("a microapp asking for shared sessions with acting tasks or commands gets the combined warning", () => {
    const sentence = "Anyone in a shared session with Notes could get it to change files or run commands.";
    expect(mixWords({ name: "Notes" }, ["agent-act", "shared-sessions"])).toBe(sentence);
    expect(mixWords({ name: "Notes" }, ["commands", "shared-sessions"])).toBe(sentence);
    expect(mixWords({ name: "Notes" }, ["agent-read", "agent-act", "commands", "shared-sessions", "domain:example.com"])).toBe(sentence);
    expect(mixWords({ name: MARKUP }, ["agent-act", "shared-sessions"])).toBe(`Anyone in a shared session with <b>Notes</b> & "more" $&${MIX}`);
  });

  it("shared sessions with agent-read alone gets none", () => {
    expect(mixWords({ name: "Notes" }, ["shared-sessions", "agent-read"])).toBeUndefined();
    expect(mixWords({ name: "Notes" }, ["agent-act", "commands"])).toBeUndefined();
  });
});
