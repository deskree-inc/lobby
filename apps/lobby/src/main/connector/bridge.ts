// The bridge: a bash script Lobby writes into its own folder, which the harness starts as its `lobby` MCP server
// on standard input and output, one JSON object per line. It answers the opening exchange itself, so a session
// that starts while Lobby is closed stays connected, and it passes each tools/call to Lobby at the address in
// the 0600 file beside it, read at the moment of the call. The script holds the tool list and no secret.
// Windows has no bash, so there the bridge is a small program with the same behaviour (native/bridge, ADR 0106), which
// Lobby copies into the same folder, with the tool list in a file beside it.
import { randomBytes } from "node:crypto";
import { readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { McpTool } from "../mcp/server";
import { writePrivate } from "../private-file";

export const BRIDGE_FILE = "lobby-bridge.sh";
export const BRIDGE_PROGRAM_FILE = "lobby-bridge.exe";
export const BRIDGE_TOOLS_FILE = "lobby-bridge-tools.json";    // read by the program at each tools/list
export const NO_BRIDGE_PROGRAM = "Lobby could not put the program that connects your agents in place. A security program may be holding it back.";
export const BRIDGE_ADDRESS_FILE = "connector-address";
export const BRIDGE_DOWN = "Lobby is not running or not reachable";

// The protocol version answered when the client asks for one that is missing or not a plain token. The same as
// PROTOCOL_VERSION in mcp/server.ts.
const DEFAULT_PROTOCOL = "2025-11-25";

// Reads one JSON-RPC line on standard input and prints "<id>TAB<method>TAB<protocolVersion>", or nothing when
// the line is not one JSON object. It checks the whole line and takes id and method from the top-level keys
// only, and protocolVersion from the top-level params object only. The id is printed only when it is a JSON
// string or number, exactly as written; the method is printed with an "s:" in front only when it is a string.
// A top level that repeats the id or the method key, or has a key written with an escape, could be read
// otherwise by Lobby's server, which keeps the last of each decoded key: a repeated id prints nothing, and
// anything else of these prints the method as "invalid", so the line is answered -32600 and never relayed.
// Every character is read through the array split() makes, once, so a long line costs one pass.
const SCANNER = String.raw`
BEGIN {
  CTRL = ""
  for (k = 1; k < 32; k++) CTRL = CTRL sprintf("%c", k)
  HEX = "0123456789abcdefABCDEF"
  DIGITS = "0123456789"
}
function digit(x) { return x != "" && index(DIGITS, x) > 0 }
function skip() { while (p <= n && (c[p] == " " || c[p] == "\t" || c[p] == "\r")) p++ }
function word(at, len, w,   k) {
  if (len != length(w)) return 0
  for (k = 1; k <= len; k++) if (c[at + k - 1] != substr(w, k, 1)) return 0
  return 1
}
function str(   q, k) {
  p++
  while (p <= n) {
    q = c[p]
    if (q == "\"") { p++; return }
    if (q == "\\") {
      p++
      q = c[p]
      if (q == "u") {
        for (k = 1; k <= 4; k++) if (c[p + k] == "" || index(HEX, c[p + k]) == 0) { bad = 1; return }
        p += 5
        continue
      }
      if (q == "" || index("\"\\/bfnrt", q) == 0) { bad = 1; return }
      p++
      continue
    }
    if (index(CTRL, q) > 0) { bad = 1; return }
    p++
  }
  bad = 1
}
function num() {
  if (c[p] == "-") p++
  if (c[p] == "0") p++
  else if (digit(c[p])) { while (digit(c[p])) p++ }
  else { bad = 1; return }
  if (c[p] == ".") {
    p++
    if (!digit(c[p])) { bad = 1; return }
    while (digit(c[p])) p++
  }
  if (c[p] == "e" || c[p] == "E") {
    p++
    if (c[p] == "+" || c[p] == "-") p++
    if (!digit(c[p])) { bad = 1; return }
    while (digit(c[p])) p++
  }
}
function lit(w) {
  if (!word(p, length(w), w)) { bad = 1; return }
  p += length(w)
}
function value(depth, inparams) {
  skip()
  if (p > n || depth > 256) { bad = 1; return }
  if (c[p] == "{") obj(depth + 1, inparams)
  else if (c[p] == "[") arr(depth + 1)
  else if (c[p] == "\"") str()
  else if (c[p] == "-" || digit(c[p])) num()
  else if (c[p] == "t") lit("true")
  else if (c[p] == "f") lit("false")
  else if (c[p] == "n") lit("null")
  else bad = 1
}
function arr(depth) {
  p++
  skip()
  if (c[p] == "]") { p++; return }
  while (!bad) {
    value(depth, 0)
    if (bad) return
    skip()
    if (c[p] == ",") { p++; continue }
    if (c[p] == "]") { p++; return }
    bad = 1
  }
}
function escaped(at, len,   k) {
  for (k = at; k < at + len; k++) if (c[k] == "\\") return 1
  return 0
}
function obj(depth, inparams,   ks, kl, vs) {
  p++
  skip()
  if (c[p] == "}") { p++; return }
  while (!bad) {
    skip()
    if (c[p] != "\"") { bad = 1; return }
    ks = p + 1
    str()
    if (bad) return
    kl = p - 1 - ks
    skip()
    if (c[p] != ":") { bad = 1; return }
    p++
    skip()
    vs = p
    value(depth, depth == 1 && word(ks, kl, "params"))
    if (bad) return
    if (depth == 1 && word(ks, kl, "id")) { IDS = vs; IDE = p; IDK = c[vs]; IDN++ }
    if (depth == 1 && word(ks, kl, "method")) { MS = vs; ME = p; MK = c[vs]; MN++ }
    if (depth == 1 && escaped(ks, kl)) ODD = 1
    if (depth == 2 && inparams && word(ks, kl, "protocolVersion")) { PS = vs; PE = p; PK = c[vs] }
    skip()
    if (c[p] == ",") { p++; continue }
    if (c[p] == "}") { p++; return }
    bad = 1
  }
}
{
  n = split($0, c, "")
  p = 1
  bad = 0
  skip()
  if (c[p] != "{") exit
  value(0, 0)
  skip()
  if (bad || p <= n) exit
  if (IDN == 1 && (IDK == "\"" || IDK == "-" || digit(IDK))) id = substr($0, IDS, IDE - IDS)
  else exit
  if (MN > 1 || ODD) method = "invalid"
  else method = MK == "\"" ? "s:" substr($0, MS + 1, ME - MS - 2) : ""
  pv = PK == "\"" ? substr($0, PS + 1, PE - PS - 2) : ""
  printf "%s\t%s\t%s", id, method, pv
}
`;

// The tool list goes inside single quotes, so every apostrophe is written as its JSON escape.
function quotedTools(tools: McpTool[]): string {
  const json = JSON.stringify({ tools }).replaceAll("'", "\\u0027");
  if (json.includes("'")) throw new Error("The bridge's tool list could not be quoted.");
  return `'${json}'`;
}

export function bridgeScript(tools: McpTool[]): string {
  if (SCANNER.includes("'")) throw new Error("The bridge's scanner could not be quoted.");
  return [
    "#!/bin/bash",
    "PATH=/usr/bin:/bin",
    "# The Lobby bridge, written by Lobby. The harness starts it as the lobby MCP server, one JSON object per line.",
    "# It answers initialize, ping and tools/list itself, and passes tools/call to Lobby at the address in the",
    "# connector-address file beside it, read at each call. A line reaches awk and curl on their standard input",
    "# only: nothing from a message is ever run or expanded. Bash 3.2, cat, awk and curl only.",
    "set -u",
    `TOOLS=${quotedTools(tools)}`,
    `SCAN='${SCANNER}'`,
    `DOWN='{"isError":true,"content":[{"type":"text","text":"${BRIDGE_DOWN}"}]}'`,
    `DEFAULT_PROTOCOL='${DEFAULT_PROTOCOL}'`,
    "TAB=$'\\t'",
    `ADDRESS_FILE="\${0%/*}/${BRIDGE_ADDRESS_FILE}"`,
    "",
    "# One reply line: the id as the request wrote it, then the rest of the message.",
    "reply() {",
    "  printf '{\"jsonrpc\":\"2.0\",\"id\":%s,%s}\\n' \"$1\" \"$2\"",
    "}",
    "",
    "# Sends the line to Lobby. The address reaches curl through a -K file descriptor, never a command line.",
    "relay() {",
    "  local address='' out='' status=1",
    "  if [ -r \"$ADDRESS_FILE\" ]; then address=$(cat \"$ADDRESS_FILE\"); fi",
    "  if [ -n \"$address\" ]; then",
    "    out=$(printf '%s' \"$line\" | /usr/bin/curl -q -sS --fail --noproxy '*' --connect-timeout 2 --max-time 3720 \\",
    "      -K <(printf 'url = \"%s\"\\n' \"$address\") \\",
    "      -H 'Content-Type: application/json' -H 'Accept: application/json' --data-binary @-)",
    "    status=$?",
    "  fi",
    "  case \"$out\" in",
    "    *$'\\n'*) status=1 ;;",
    "    '{'*) ;;",
    "    *) status=1 ;;",
    "  esac",
    "  if [ \"$status\" -eq 0 ]; then",
    "    printf '%s\\n' \"$out\"",
    "  else",
    "    reply \"$1\" \"\\\"result\\\":$DOWN\"",
    "  fi",
    "}",
    "",
    "while IFS= read -r line || [ -n \"$line\" ]; do",
    "  [ -z \"$line\" ] && continue",
    "  parsed=$(printf '%s' \"$line\" | awk \"$SCAN\")",
    "  [ -z \"$parsed\" ] && continue",
    "  id=${parsed%%\"$TAB\"*}",
    "  rest=${parsed#*\"$TAB\"}",
    "  method=${rest%%\"$TAB\"*}",
    "  asked=${rest#*\"$TAB\"}",
    "  case \"$method\" in",
    "    s:initialize)",
    "      if ! [[ $asked =~ ^[0-9A-Za-z._-]+$ ]]; then asked=$DEFAULT_PROTOCOL; fi",
    "      reply \"$id\" \"\\\"result\\\":{\\\"protocolVersion\\\":\\\"$asked\\\",\\\"capabilities\\\":{\\\"tools\\\":{}},\\\"serverInfo\\\":{\\\"name\\\":\\\"lobby\\\",\\\"version\\\":\\\"0.0.0\\\"}}\"",
    "      ;;",
    "    s:ping) reply \"$id\" '\"result\":{}' ;;",
    "    s:tools/list) reply \"$id\" \"\\\"result\\\":$TOOLS\" ;;",
    "    s:tools/call) relay \"$id\" ;;",
    "    invalid) reply \"$id\" '\"error\":{\"code\":-32600,\"message\":\"Invalid Request\"}' ;;",
    "    *) reply \"$id\" '\"error\":{\"code\":-32601,\"message\":\"Method not found\"}' ;;",
    "  esac",
    "done",
    "exit 0",
    "",
  ].join("\n");
}

// What a replacement can leave: a program that a session was still running, lobby-bridge.old-<16 hex>.exe, or one that was
// never finished.
const LEFT = /^(?:lobby-bridge\.old-[0-9a-f]{16}\.exe|\.lobby-bridge\.exe\.[0-9a-f]{16}\.tmp)$/;

// The program's path, once it and its tool list are in Lobby's folder. `built` is the one that came with this Lobby. The
// copy's path stays the same from one Lobby to the next, where the installed Lobby's own folder changes at each update,
// so an agent's entry stays right. A copy that is the same already is left alone, and one that can't be replaced just
// now goes on being used: every Lobby's answers the same way. With no copy at all it rejects.
export async function writeBridgeProgram(supportDir: string, tools: McpTool[], built: string): Promise<string> {
  const path = join(supportDir, BRIDGE_PROGRAM_FILE);
  await patiently(() => writePrivate(supportDir, BRIDGE_TOOLS_FILE, JSON.stringify({ tools })));
  try {
    await replaceProgram(supportDir, path, built);
  } catch {
    const there = await stat(path).then((s) => s.isFile(), () => false);
    if (!there) throw new Error(NO_BRIDGE_PROGRAM);
  }
  // One still running can't be deleted: it goes the next time, once its session is over.
  for (const name of await readdir(supportDir)) {
    if (LEFT.test(name)) await rm(join(supportDir, name), { force: true }).catch(() => {});
  }
  return path;
}

async function replaceProgram(supportDir: string, path: string, built: string): Promise<void> {
  // Read and written, not copied: a copy would keep the mark Windows puts on a file that came in a downloaded zip.
  const program = await patiently(() => readFile(built));
  const current = await patiently(() => readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }));
  if (current?.equals(program)) return;
  const temp = join(supportDir, `.${BRIDGE_PROGRAM_FILE}.${randomBytes(8).toString("hex")}.tmp`);
  try {
    await writeFile(temp, program, { flag: "wx", mode: 0o700 });
    if (current === undefined) return await patiently(() => rename(temp, path));
    // Windows lets a program that is running be renamed, never replaced.
    const aside = join(supportDir, `lobby-bridge.old-${randomBytes(8).toString("hex")}.exe`);
    await patiently(() => rename(path, aside));
    try {
      await patiently(() => rename(temp, path));
    } catch (error) {
      await patiently(() => rename(aside, path));
      throw error;
    }
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

// Windows refuses to rename or replace a file while a program has it open, which a bridge does for a moment at each read
// and a virus scanner as soon as a program is written.
async function patiently<T>(work: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await work();
    } catch (error) {
      if (tries === 10 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20 * tries));
    }
  }
}

// The script's path. It is written through a 0700 temp file and a rename, so it is never on disk without its
// execute bit, and it is left alone when it already holds exactly this text with that mode.
export async function writeBridge(supportDir: string, tools: McpTool[]): Promise<string> {
  const path = join(supportDir, BRIDGE_FILE);
  const text = bridgeScript(tools);
  let current: { text: string; mode: number } | undefined;
  try {
    current = { text: await readFile(path, "utf8"), mode: (await stat(path)).mode & 0o777 };
  } catch {
    current = undefined;
  }
  if (current?.text !== text || current.mode !== 0o700) await writePrivate(supportDir, BRIDGE_FILE, text, 0o700);
  return path;
}

// The connector's address, one line, mode 0600. null removes the file; a missing file is not an error.
export async function writeBridgeAddress(supportDir: string, url: string | null): Promise<void> {
  if (url === null) {
    await patiently(() => rm(join(supportDir, BRIDGE_ADDRESS_FILE), { force: true }));
    return;
  }
  await patiently(() => writePrivate(supportDir, BRIDGE_ADDRESS_FILE, `${url}\n`));
}
