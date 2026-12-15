import { describe, expect, it, vi } from "vitest";
import { writeInvitation, type Invitation } from "./invitation";
import { CANCELLED, joinFromPage, OTHER_MICROAPP, TO_REVIEW, type JoinBoxAnswer, type JoinBoxDeps, type JoinBoxDetails } from "./join-box";
import { newSessionKey } from "./seal";
import type { JoinStep } from "./transfer";

const NOTICE = "If you connect directly, the other people in this session can see your network address.";
const invitationTo = (id: string) => writeInvitation({
  relay: "wss://relay.example.com", session: "0123456789abcdef0123456789abcdef", key: newSessionKey(),
  microapp: { id, name: id, digest: "ab".repeat(32) },
});

// The box answers in turn with what each test types; every time it is shown, what it showed is kept.
function make(answers: JoinBoxAnswer[], over: Partial<JoinBoxDeps> = {}) {
  const shown: JoinBoxDetails[] = [];
  const deps: JoinBoxDeps = {
    name: (id) => (id === "rocket" ? "Rocket" : undefined),
    ask: vi.fn(async (d: JoinBoxDetails) => {
      shown.push(d);
      return answers.shift() ?? "cancel";
    }),
    relayOnly: () => false,
    savedName: () => "Ada",
    noticeWords: () => NOTICE,
    prepare: vi.fn(async (): Promise<JoinStep> => ({ step: "ready" })),
    discard: vi.fn(async () => undefined),
    join: vi.fn(async (_i: Invitation, _name: string, _opts: { sawAddressNotice: boolean }) => ({ ok: true as const })),
    review: vi.fn(),
    allowLoopback: false,
    ...over,
  };
  return { deps, shown };
}

describe("a microapp's join box", () => {
  it("Cancel joins nothing and asks no service", async () => {
    const { deps, shown } = make(["cancel"]);
    expect(await joinFromPage("rocket", deps)).toEqual({ ok: false, reason: CANCELLED });
    expect(shown).toEqual([{ kind: "join", title: "Join a session of Rocket", note: NOTICE, text: "", name: "Ada", error: "" }]);
    expect(deps.prepare).not.toHaveBeenCalled();
    expect(deps.join).not.toHaveBeenCalled();
  });

  it("an invitation to this microapp is joined under the name typed, with the notice seen", async () => {
    const text = invitationTo("rocket");
    const { deps } = make([{ text: `  ${text}\n`, name: " Grace " }]);
    expect(await joinFromPage("rocket", deps)).toEqual({ ok: true });
    expect(deps.join).toHaveBeenCalledTimes(1);
    const [invitation, name, opts] = vi.mocked(deps.join).mock.calls[0]!;
    expect(invitation.microapp.id).toBe("rocket");
    expect(name).toBe("Grace");
    expect(opts).toEqual({ sawAddressNotice: true });
  });

  it("on the relay only, the box shows no notice and the join says none was seen", async () => {
    const { deps, shown } = make([{ text: invitationTo("rocket"), name: "Ada" }], { relayOnly: () => true });
    expect(await joinFromPage("rocket", deps)).toEqual({ ok: true });
    expect(shown[0]!.note).toBe("");
    expect(vi.mocked(deps.join).mock.calls[0]![2]).toEqual({ sawAddressNotice: false });
  });

  it("each refusal is shown in the box with what was typed kept, until the person joins", async () => {
    const good = invitationTo("rocket");
    const join = vi.fn()
      .mockResolvedValueOnce({ ok: false, reason: "Someone in this session already uses that name." })
      .mockResolvedValueOnce({ ok: true });
    const { deps, shown } = make([
      { text: "   ", name: "Ada" },
      { text: "not an invitation", name: "Ada" },
      { text: invitationTo("notes"), name: "Ada" },
      { text: good, name: "Ada" },
      { text: good, name: "Ada 2" },
    ], { join });
    expect(await joinFromPage("rocket", deps)).toEqual({ ok: true });
    expect(shown.map((d) => d.error)).toEqual([
      "",
      "Paste the invitation someone sent you.",
      "An invitation must start with lobby:join# and hold an invitation written by Lobby.",
      OTHER_MICROAPP,
      "Someone in this session already uses that name.",
    ]);
    expect(shown[2]!.text).toBe("not an invitation");
    expect(shown[4]!.text).toBe(good);
    expect(join).toHaveBeenCalledTimes(2);
    // no refusal holds the invitation or its key
    for (const d of shown) expect(d.error).not.toContain(good.slice("lobby:join#".length, 40));
  });

  it("a refused preparation, or one that throws, is shown in the box and joins nothing", async () => {
    const prepare = vi.fn()
      .mockResolvedValueOnce({ step: "refused", reason: "The microapp could not be fetched from the host." })
      .mockRejectedValueOnce(new Error("lobby:join#secret"));
    const { deps, shown } = make([{ text: invitationTo("rocket"), name: "Ada" }, { text: invitationTo("rocket"), name: "Ada" }], { prepare });
    expect(await joinFromPage("rocket", deps)).toEqual({ ok: false, reason: CANCELLED });
    expect(shown.map((d) => d.error).slice(1)).toEqual(["The microapp could not be fetched from the host.", "Lobby could not do that. Try again."]);
    expect(deps.join).not.toHaveBeenCalled();
  });

  it("when the host's copy needs a review, the box closes and the invitation goes to Lobby's join page", async () => {
    const text = invitationTo("rocket");
    const prepare = vi.fn(async (): Promise<JoinStep> => ({ step: "review", staged: { token: "t1" } as never }));
    const { deps } = make([{ text, name: "Ada" }], { prepare });
    expect(await joinFromPage("rocket", deps)).toEqual({ ok: false, reason: TO_REVIEW });
    expect(deps.discard).toHaveBeenCalledWith("t1");
    expect(deps.review).toHaveBeenCalledWith(text);
    expect(deps.join).not.toHaveBeenCalled();
  });

  it("a microapp that is not installed gets no box", async () => {
    const { deps } = make([]);
    expect(await joinFromPage("gone", deps)).toEqual({ ok: false, reason: "That microapp is not installed." });
    expect(deps.ask).not.toHaveBeenCalled();
  });

  it("a microapp removed while its box is up joins nothing and is not offered again", async () => {
    let installed = true;
    const { deps } = make([{ text: invitationTo("rocket"), name: "Ada" }], { name: () => (installed ? "Rocket" : undefined) });
    vi.mocked(deps.ask).mockImplementationOnce(async () => { installed = false; return { text: invitationTo("rocket"), name: "Ada" }; });
    expect(await joinFromPage("rocket", deps)).toEqual({ ok: false, reason: "That microapp is not installed." });
    expect(deps.prepare).not.toHaveBeenCalled();
    expect(deps.review).not.toHaveBeenCalled();
  });
});
