import { expect, it } from "vitest";
import type { Making } from "../../shared/making";
import { makingNews } from "./news";

const m = (over: Partial<Making>): Making => ({ id: "1", state: "working", agent: "codex", files: [], asks: [], assumed: [], read: "no", tried: false, open: [], fixed: [], ...over });

it("says once that an app is ready or couldn't be made, and nothing of one the person stopped", () => {
  const news = makingNews();
  expect(news([m({ state: "ready", name: "Old" })])).toBeUndefined();
  expect(news([m({ state: "working" })])).toBeUndefined();
  expect(news([m({ state: "ready", name: "Tea timer" })])).toEqual({ id: "1", title: "Tea timer is ready to try", body: "Try it, then decide whether to add it." });
  expect(news([m({ state: "ready", name: "Tea timer" })])).toBeUndefined();
  news([m({})]);
  expect(news([m({ state: "ready", name: "Tea timer", open: [{ by: "reader", text: "x" }] })])?.body).toBe("One thing in it still needs a look.");
  news([m({ name: "Tea timer" })]);
  expect(news([m({ state: "ready", name: "Tea timer", reason: "Nothing was changed." })])).toEqual({ id: "1", title: "Tea timer wasn't changed", body: "Nothing was changed." });
  news([m({})]);
  expect(news([m({ state: "failed", reason: "Why." })])).toEqual({ id: "1", title: "Your app couldn't be made", body: "Why." });
  news([m({})]);
  expect(news([m({ state: "stopped" })])).toBeUndefined();
  news([m({})]);
  expect(news([])).toBeUndefined();
});
