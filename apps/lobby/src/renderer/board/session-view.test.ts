import { describe, expect, it } from "vitest";
import { canRemove, headLine, letterOf, readsSessions, sessionStatus, trail } from "./session-view";
import type { SharedSession } from "../../shared/types";

const people = [{ participant: 0, name: "Host" }, { participant: 3, name: "<b>G</b>uest" }, { participant: 5, name: "Sam" }];
const hosting: SharedSession = { role: "host", state: "live", people };
const joined: SharedSession = { role: "guest", state: "live", people };

describe("the read gate", () => {
  it("says no with no tab open inside, and no while hidden", () => {
    expect(readsSessions(0, "visible")).toBe(false);
    expect(readsSessions(0, "hidden")).toBe(false);
    expect(readsSessions(2, "hidden")).toBe(false);
  });
  it("says yes only with at least one tab while visible", () => {
    expect(readsSessions(1, "visible")).toBe(true);
    expect(readsSessions(4, "visible")).toBe(true);
  });
});

it("the control reads In a session with the success dot while live, and Reconnecting… with the warning dot", () => {
  expect(sessionStatus("live")).toEqual({ words: "In a session", dot: "success" });
  expect(sessionStatus("reconnecting")).toEqual({ words: "Reconnecting…", dot: "warning" });
});

it("the head says Hosting for the host, and who hosts it for a guest", () => {
  expect(headLine(hosting)).toBe("Hosting");
  expect(headLine(joined)).toBe("Joined · hosted by Host");
});

it("the host is You · host on the host's side and Host on a guest's; nobody else has a trail", () => {
  expect(trail(hosting, 0)).toBe("You · host");
  expect(trail(joined, 0)).toBe("Host");
  for (const s of [hosting, joined]) {
    expect(trail(s, 3)).toBeUndefined();
    expect(trail(s, 5)).toBeUndefined();
  }
});

it("only the host gets Remove, and only for participants other than 0", () => {
  expect(canRemove(hosting, 0)).toBe(false);
  expect(canRemove(hosting, 3)).toBe(true);
  expect(canRemove(hosting, 5)).toBe(true);
  for (const p of [0, 3, 5]) expect(canRemove(joined, p)).toBe(false);
});

it("a person's letter is the first character of the name, upper-cased", () => {
  expect(letterOf("host")).toBe("H");
  expect(letterOf("<b>G</b>uest")).toBe("<");
  expect(letterOf("élan")).toBe("É");
  expect(letterOf("")).toBe("");
});
