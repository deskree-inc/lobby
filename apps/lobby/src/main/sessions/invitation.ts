// The invitation to a session: one line, a link then base64url of the JSON of the relay, the session id, the key and the
// microapp (ADR 0061). Lobby writes the https form, which chat apps make clickable: its page hands the part after the # to
// Lobby as a lobby:join# link, and that part never reaches the page's server. The reader takes either form, pasted.
// Every field is outside input, since any web page can hand Lobby a lobby: link (Task 108). The reader never throws, and
// every refusal is one of the fixed sentences below: none holds the key or any of the text it was given.
import { isIP } from "node:net";
import { isGlobalUnicast } from "../host/network-guard";
import { checkGitUrl } from "../microapps/git";
import { isAllowedDomain, isPlainObject, MICROAPP_ID } from "../microapps/manifest";
import type { SessionKey } from "./seal";
import { WIRE_VERSION, type SessionId } from "./wire";

export interface Invitation {
  relay: string;                                  // wss://host[:port][/path]
  session: SessionId;
  key: SessionKey;
  microapp: { id: string; name: string; digest: string; from?: { git: string; commit: string; subfolder?: string } };
}

// Every sentence is fixed words.
const NOT_TEXT = "An invitation must be text.";
const TOO_LONG = "An invitation cannot be longer than 4096 characters.";
const NOT_INVITATION = "An invitation must be a link written by Lobby.";
const DAMAGED = "The invitation is damaged and could not be read.";
const SHAPE = "The invitation does not hold the fields Lobby expects.";
const VERSION = "The invitation is from another version of Lobby.";
const SESSION = "The invitation's session id must be 32 lower-case hex characters.";
const KEY = "The invitation's key must be 32 bytes.";
const MICROAPP = "The invitation's microapp id is not a valid microapp id.";
const NAME = "The invitation's microapp name cannot be empty.";
const NAME_LONG = "The invitation's microapp name cannot be longer than 100 characters.";
const DIGEST = "The invitation's microapp digest must be 64 lower-case hex characters.";
const GIT = "The invitation's git address must be a public https:// address of a repository.";
const COMMIT_SHAPE = "The invitation's commit must be 40 or 64 lower-case hex characters.";
const SUBFOLDER = "The invitation's subfolder must be a relative path of plain folder names.";
const RELAY_NOT_ADDRESS = "A relay address must be a wss:// address.";
const RELAY_BLANK = "A relay address cannot hold a space, a line break or a control character.";
const RELAY_EXTRA = "A relay address cannot hold a query or a fragment.";
const RELAY_SIGNED_IN = "A relay address cannot hold a user name or a password.";
const RELAY_NOT_WSS = "A relay address must start with wss://.";
const RELAY_HOST = "A relay address must name a public host, not a private, loopback or local one.";

// The page that hands an invitation to Lobby (ADR 0061), and the link it hands over, which is what macOS opens Lobby with.
export const JOIN_PAGE = "https://deskree-inc.github.io/lobby-microapps/join/#";
export const LOBBY_LINK = "lobby:join#";
const PREFIXES = [JOIN_PAGE, LOBBY_LINK];
const MAX_TEXT = 4096;
const MAX_NAME = 100;                             // code points
const KEY_BYTES = 32;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const KEY_TEXT = /^[A-Za-z0-9_-]{43}$/;
const SESSION_ID = /^[0-9a-f]{32}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
// Every own key is one of the allowed, and every required one is there.
const keysAre = (o: object, required: string[], optional: string[] = []) =>
  Object.keys(o).every((k) => required.includes(k) || optional.includes(k)) && required.every((k) => own(o, k));

function plainSubfolder(path: unknown): boolean {
  return typeof path === "string" && path !== "" && !path.includes("\\") && !path.includes("\0")
    && path.split("/").every((name) => name !== "" && name !== "." && name !== "..");
}

// Bytes for text that is strict unpadded base64url: Node's decoder skips characters it does not know, so the alphabet is
// checked and the bytes must encode back to the very same text.
function fromBase64url(text: string): Buffer | undefined {
  if (!BASE64URL.test(text)) return undefined;
  const bytes = Buffer.from(text, "base64url");
  return bytes.toString("base64url") === text ? bytes : undefined;
}

export function writeInvitation(i: Invitation): string {
  const m = i.microapp;
  const from = m.from && (m.from.subfolder === undefined
    ? { git: m.from.git, commit: m.from.commit }
    : { git: m.from.git, commit: m.from.commit, subfolder: m.from.subfolder });
  const microapp = from ? { id: m.id, name: m.name, digest: m.digest, from } : { id: m.id, name: m.name, digest: m.digest };
  const json = JSON.stringify({ v: WIRE_VERSION, relay: i.relay, session: i.session, key: Buffer.from(i.key.bytes).toString("base64url"), microapp });
  return JOIN_PAGE + Buffer.from(json, "utf8").toString("base64url");
}

export function readInvitation(text: string, opts?: { allowLoopback?: boolean }): { ok: true; invitation: Invitation } | { ok: false; reason: string } {
  const refuse = (reason: string) => ({ ok: false as const, reason });
  if (typeof text !== "string") return refuse(NOT_TEXT);
  const trimmed = text.trim();
  if (trimmed.length > MAX_TEXT) return refuse(TOO_LONG);
  const prefix = PREFIXES.find((p) => trimmed.startsWith(p));
  if (prefix === undefined) return refuse(NOT_INVITATION);
  let value: unknown;
  try {
    const bytes = fromBase64url(trimmed.slice(prefix.length));
    if (!bytes) return refuse(DAMAGED);
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return refuse(DAMAGED);
  }

  if (!isPlainObject(value)) return refuse(SHAPE);
  // The version first: another version of Lobby may write other fields.
  if (!own(value, "v") || value.v !== WIRE_VERSION) return refuse(VERSION);
  if (!keysAre(value, ["v", "relay", "session", "key", "microapp"])) return refuse(SHAPE);
  const m = value.microapp;
  if (!isPlainObject(m) || !keysAre(m, ["id", "name", "digest"], ["from"])) return refuse(SHAPE);
  const from = own(m, "from") ? m.from : undefined;
  if (own(m, "from") && (!isPlainObject(from) || !keysAre(from, ["git", "commit"], ["subfolder"]))) return refuse(SHAPE);

  const relay = value.relay;
  const relayProblem = relayAddressProblem(relay as string, opts);
  if (relayProblem !== undefined) return refuse(relayProblem);
  if (typeof value.session !== "string" || !SESSION_ID.test(value.session)) return refuse(SESSION);
  const keyText = value.key;
  const keyBytes = typeof keyText === "string" && KEY_TEXT.test(keyText) ? fromBase64url(keyText) : undefined;
  if (!keyBytes || keyBytes.length !== KEY_BYTES) return refuse(KEY);

  if (typeof m.id !== "string" || !MICROAPP_ID.test(m.id)) return refuse(MICROAPP);
  if (typeof m.name !== "string" || m.name === "") return refuse(NAME);
  if ([...m.name].length > MAX_NAME) return refuse(NAME_LONG);
  if (typeof m.digest !== "string" || !SHA256.test(m.digest)) return refuse(DIGEST);
  let checkedFrom: { git: string; commit: string; subfolder?: string } | undefined;
  if (isPlainObject(from)) {
    if (typeof from.git !== "string" || !checkGitUrl(from.git).ok) return refuse(GIT);
    if (typeof from.commit !== "string" || !COMMIT.test(from.commit)) return refuse(COMMIT_SHAPE);
    const subfolder = own(from, "subfolder") ? from.subfolder : undefined;
    if (own(from, "subfolder") && !plainSubfolder(subfolder)) return refuse(SUBFOLDER);
    checkedFrom = typeof subfolder === "string"
      ? { git: from.git, commit: from.commit, subfolder }
      : { git: from.git, commit: from.commit };
  }

  // Built anew from the checked values; the key is copied into a buffer of its own, never a view into Node's pool.
  const microapp = checkedFrom
    ? { id: m.id, name: m.name, digest: m.digest, from: checkedFrom }
    : { id: m.id, name: m.name, digest: m.digest };
  return { ok: true, invitation: { relay: relay as string, session: value.session, key: { bytes: new Uint8Array(keyBytes) }, microapp } };
}

// The check is on the text alone and looks up no name. The one address the test flag adds is ws:// to 127.0.0.1.
export function relayAddressProblem(address: string, opts?: { allowLoopback?: boolean }): string | undefined {
  if (typeof address !== "string") return RELAY_NOT_ADDRESS;
  if (/[\s\p{Cc}]/u.test(address)) return RELAY_BLANK;
  let parsed: URL;
  try {
    parsed = new URL(address);
  } catch {
    return RELAY_NOT_ADDRESS;
  }
  if (address.includes("?") || address.includes("#")) return RELAY_EXTRA;
  if (parsed.username !== "" || parsed.password !== "") return RELAY_SIGNED_IN;
  if (opts?.allowLoopback === true && parsed.protocol === "ws:" && parsed.hostname === "127.0.0.1") return undefined;
  if (parsed.protocol !== "wss:") return RELAY_NOT_WSS;
  const host = parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]") ? parsed.hostname.slice(1, -1) : parsed.hostname;
  if (isIP(host) !== 0) return isGlobalUnicast(host) ? undefined : RELAY_HOST;
  return isAllowedDomain(host) ? undefined : RELAY_HOST;
}
