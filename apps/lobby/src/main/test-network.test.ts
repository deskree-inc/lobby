import { describe, expect, it } from "vitest";
import { testNetwork } from "./test-network";

const BOTH = { LOBBY_TEST_HOST_RULES: "MAP granted.example.com 127.0.0.1:4443", LOBBY_TEST_CERT: "/tmp/cert.pem" };

describe("testNetwork", () => {
  it("a packaged app never gets the test network, whatever the environment holds", () => {
    expect(testNetwork(true, BOTH)).toBeUndefined();
    expect(testNetwork(true, { LOBBY_TEST_HOST_RULES: "x", LOBBY_TEST_CERT: "y" })).toBeUndefined();
  });

  it("an unpackaged app gets it only when both variables are set and not empty", () => {
    expect(testNetwork(false, {})).toBeUndefined();
    expect(testNetwork(false, { LOBBY_TEST_HOST_RULES: BOTH.LOBBY_TEST_HOST_RULES })).toBeUndefined();
    expect(testNetwork(false, { LOBBY_TEST_CERT: BOTH.LOBBY_TEST_CERT })).toBeUndefined();
    expect(testNetwork(false, { ...BOTH, LOBBY_TEST_CERT: "" })).toBeUndefined();
    expect(testNetwork(false, { ...BOTH, LOBBY_TEST_HOST_RULES: "" })).toBeUndefined();
  });

  it("an unpackaged app with both set gets the two values", () => {
    expect(testNetwork(false, BOTH)).toEqual({ hostRules: BOTH.LOBBY_TEST_HOST_RULES, certFile: BOTH.LOBBY_TEST_CERT });
  });
});
