import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { WireError, wirePeer } from "./acp-wire";

// One peer over in-memory streams: `agent` writes what the peer reads, `sent` collects what the peer writes.
function setup() {
  const agent = new PassThrough();
  const toAgent = new PassThrough();
  const sent: unknown[] = [];
  let partial = "";
  toAgent.setEncoding("utf8");
  toAgent.on("data", (chunk: string) => {
    const lines = (partial + chunk).split("\n");
    partial = lines.pop() ?? "";
    for (const line of lines) sent.push(JSON.parse(line));
  });
  const peer = wirePeer(agent, toAgent);
  return { agent, sent, peer };
}

const tick = () => new Promise((r) => setTimeout(r, 20));
const line = (msg: unknown) => JSON.stringify(msg) + "\n";

describe("wirePeer", () => {
  it("two messages in one chunk, and one message split across two chunks, are each read once", async () => {
    const { agent, peer } = setup();
    const seen: unknown[] = [];
    peer.onNotification((method, params) => seen.push({ method, params }));
    agent.write(line({ jsonrpc: "2.0", method: "a", params: 1 }) + line({ jsonrpc: "2.0", method: "b", params: 2 }));
    const split = line({ jsonrpc: "2.0", method: "c", params: "é and ü" });
    const bytes = Buffer.from(split, "utf8");
    const cut = bytes.indexOf(Buffer.from("é")) + 1; // inside the two bytes of one character
    agent.write(bytes.subarray(0, cut));
    await tick();
    agent.write(bytes.subarray(cut));
    await tick();
    expect(seen).toEqual([
      { method: "a", params: 1 },
      { method: "b", params: 2 },
      { method: "c", params: "é and ü" },
    ]);
  });

  it("a line that is not JSON is ignored and the next message is still read", async () => {
    const { agent, peer } = setup();
    const seen: string[] = [];
    peer.onNotification((method) => seen.push(method));
    agent.write("this is not json\n");
    agent.write(line({ jsonrpc: "1.0", method: "wrong-version" }));
    agent.write(line([1, 2, 3]));
    agent.write(line({ jsonrpc: "2.0", method: "ok" }));
    await tick();
    expect(seen).toEqual(["ok"]);
  });

  it("a reply to an unknown id is ignored", async () => {
    const { agent, sent, peer } = setup();
    const answer = peer.request("first", {});
    await tick();
    const id = (sent[0] as { id: number }).id;
    agent.write(line({ jsonrpc: "2.0", id: id + 100, result: "not for anyone" }));
    agent.write(line({ jsonrpc: "2.0", id, result: "mine" }));
    await expect(answer).resolves.toBe("mine");
  });

  it("an error reply rejects with WireError and its code", async () => {
    const { agent, sent, peer } = setup();
    const answer = peer.request("session/new", { cwd: "/made/up" });
    await tick();
    const id = (sent[0] as { id: number }).id;
    agent.write(line({ jsonrpc: "2.0", id, error: { code: -32000, message: "agent-marker-text", data: "agent-marker-data" } }));
    const error = await answer.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WireError);
    expect((error as WireError).code).toBe(-32000);
    expect((error as WireError).message).not.toContain("agent-marker");
    expect((error as WireError).message).not.toContain("/made/up");
  });

  it("the agent's request whose handler throws gets a JSON-RPC error reply", async () => {
    const { agent, sent, peer } = setup();
    peer.onRequest(async (method) => {
      if (method === "unknown/method") throw new WireError(-32601, "not handled");
      throw new Error("secret detail");
    });
    agent.write(line({ jsonrpc: "2.0", id: 5, method: "unknown/method", params: {} }));
    agent.write(line({ jsonrpc: "2.0", id: "six", method: "broken", params: {} }));
    await tick();
    expect(sent).toContainEqual({ jsonrpc: "2.0", id: 5, error: { code: -32601, message: "Method not found" } });
    expect(sent).toContainEqual({ jsonrpc: "2.0", id: "six", error: { code: -32603, message: "Internal error" } });
  });

  it("close rejects every pending request", async () => {
    const { peer } = setup();
    const one = peer.request("one", {});
    const two = peer.request("two", {});
    peer.close();
    await expect(one).rejects.toBeInstanceOf(Error);
    await expect(two).rejects.toBeInstanceOf(Error);
    await expect(peer.request("three", {})).rejects.toBeInstanceOf(Error);
    peer.close(); // a second close does nothing
  });

  it("a line over 8 MB closes the peer", async () => {
    const { agent, peer } = setup();
    const seen: string[] = [];
    peer.onNotification((method) => seen.push(method));
    const pending = peer.request("waiting", {});
    const big = Buffer.alloc(8 * 1024 * 1024 + 1, "a".charCodeAt(0)); // no newline yet
    agent.write(big);
    await expect(pending).rejects.toBeInstanceOf(Error);
    agent.write(line({ jsonrpc: "2.0", method: "after" }));
    await tick();
    expect(seen).toEqual([]);
    await expect(peer.request("later", {})).rejects.toBeInstanceOf(Error);
  });
});
