import { describe, expect, it } from "vitest";
import type { PermissionAsk } from "../connectors/types";
import { PermissionBroker } from "./broker";

function ask(id: string, taskId = "t1"): PermissionAsk {
  return { id, taskId, toolName: "Write", summary: "hello.txt" };
}

// Settles to "pending" if the promise has not settled by the next macrotask.
async function state(p: Promise<{ allow: boolean }>): Promise<string> {
  const pending = new Promise<string>((r) => setTimeout(() => r("pending"), 0));
  return Promise.race([p.then((v) => JSON.stringify(v), () => "rejected"), pending]);
}

describe("Review Focus 4, broker", () => {
  it("an unanswered ask stays pending and does not reject", async () => {
    const broker = new PermissionBroker();
    const seen: PermissionAsk[][] = [];
    broker.onChange((pending) => seen.push(pending));
    const answer = broker.ask(ask("a1"));
    await new Promise((r) => setTimeout(r, 50));
    expect(await state(answer)).toBe("pending");
    expect(broker.pending()).toEqual([ask("a1")]);
    expect(seen).toEqual([[ask("a1")]]);
    expect(broker.ask(ask("a1"))).toBe(answer);
    broker.answer("a1", true);
    expect(await answer).toEqual({ allow: true });
    expect(broker.pending()).toEqual([]);
  });

  it("denyAllFor resolves only that task's asks as deny", async () => {
    const broker = new PermissionBroker();
    const a = broker.ask(ask("a1", "t1"));
    const b = broker.ask(ask("b1", "t2"));
    const c = broker.ask(ask("a2", "t1"));
    broker.denyAllFor("t1");
    expect(await a).toEqual({ allow: false });
    expect(await c).toEqual({ allow: false });
    expect(await state(b)).toBe("pending");
    expect(broker.pending()).toEqual([ask("b1", "t2")]);
  });

  it("denyAll resolves everything as deny", async () => {
    const broker = new PermissionBroker();
    const seen: PermissionAsk[][] = [];
    const answers = [broker.ask(ask("a1", "t1")), broker.ask(ask("b1", "t2"))];
    broker.onChange((pending) => seen.push(pending));
    broker.denyAll();
    expect(await Promise.all(answers)).toEqual([{ allow: false }, { allow: false }]);
    expect(broker.pending()).toEqual([]);
    expect(seen).toEqual([[]]);
  });

  it("answering an unknown id does nothing", async () => {
    const broker = new PermissionBroker();
    const answer = broker.ask(ask("a1"));
    let changes = 0;
    broker.onChange(() => changes++);
    broker.answer("nope", true);
    expect(changes).toBe(0);
    expect(broker.pending()).toEqual([ask("a1")]);
    expect(await state(answer)).toBe("pending");
  });
});
