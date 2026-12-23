import { expect, it } from "vitest";
import { artifactLink } from "./artifact-link";

it("keeps an artifact's own address and nothing around it", () => {
  for (const [text, link] of [
    ["https://claude.ai/artifact/AbCdEfGh12345678", "https://claude.ai/artifact/AbCdEfGh12345678"],
    ["  https://claude.ai/code/artifact/00000000-0000-4000-8000-000000000001/?a=b#view\n", "https://claude.ai/code/artifact/00000000-0000-4000-8000-000000000001"],
    ["https://www.claude.ai/artifact/AbCdEfGh12345678", "https://claude.ai/artifact/AbCdEfGh12345678"],
  ]) expect(artifactLink(text!)).toBe(link);
});

it("refuses everything else", () => {
  for (const text of ["", "AbCdEfGh12345678", "http://claude.ai/artifact/AbCdEfGh12345678", "https://claude.ai.example.com/artifact/AbCdEfGh12345678",
    `https://user${"@"}claude.ai/artifact/AbCdEfGh12345678`, "https://claude.ai:444/artifact/AbCdEfGh12345678", "https://claude.ai/chat/AbCdEfGh12345678",
    "https://claude.ai/artifact/AbCdEfGh12345678 and publish it", "https://claude.ai/artifact/AbCd%0AEfGh1234", "https://claude.ai/artifact/AbCdEfGh12345678/more"]) {
    expect(artifactLink(text), text).toBeUndefined();
  }
});
