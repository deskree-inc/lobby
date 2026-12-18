// Builds native/speech/build/lobby-speech, the program that turns speech into text for microapps (ADR 0084, 0085):
// `pnpm --filter lobby build:speech`. It links native/speech/speech.cpp and speak.cpp against Moonshine Voice's shared
// library, as Moonshine publishes it in its Python package on PyPI, and takes the headers from Moonshine's GitHub
// release. Both are fetched once and checked against the SHA-256 written here, and both are ignored by git. The program
// is 74 KB and looks for the library beside itself: Lobby downloads the library on the person's yes (a component,
// ADR 0085) and copies this program next to it. Apple silicon only: on another Mac this does nothing.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "v0.1.6";
const ARCHIVE = "moonshine-voice-macos-arm64.tar.gz";
const SHA256 = "809555a4e2c9a6972c0960a4cbf08b95121763ca17bce69f817adaac3b804fd0";
const URL_ = `https://github.com/moonshine-ai/moonshine/releases/download/${VERSION}/${ARCHIVE}`;

// The same package Lobby downloads as a component (src/main/components/components.ts).
const WHEEL = "https://files.pythonhosted.org/packages/25/ad/91ef5908f592faff47dd4e03073b3eb073ce88f984f6bc86031e02057a69/moonshine_voice-0.1.6-py3-none-macosx_15_0_arm64.whl";
const WHEEL_SHA256 = "71f0fa9d0b01fa317f86a85e846e9faa247be985f92b50970817dd999e400ff4";

const here = join(dirname(fileURLToPath(import.meta.url)), "..", "native", "speech");
const vendor = join(here, "vendor");
const lib = join(vendor, "moonshine-voice-macos-arm64");
const shared = join(here, "vendor-shared");
const out = join(here, "build", "lobby-speech");

if (process.platform !== "darwin" || process.arch !== "arm64") {
  console.log("lobby-speech is built on Apple silicon only: skipped.");
  process.exit(0);
}

if (!existsSync(join(lib, "lib", "libmoonshine.a")) || !existsSync(join(vendor, "version")) || readFileSync(join(vendor, "version"), "utf8").trim() !== SHA256) {
  rmSync(vendor, { recursive: true, force: true });
  mkdirSync(vendor, { recursive: true });
  console.log(`Fetching Moonshine Voice ${VERSION}`);
  const res = await fetch(URL_);
  if (!res.ok) throw new Error(`The library could not be fetched: ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const sum = createHash("sha256").update(bytes).digest("hex");
  if (sum !== SHA256) throw new Error(`The library is not the one expected: its SHA-256 is ${sum}`);
  const archive = join(vendor, ARCHIVE);
  writeFileSync(archive, bytes);
  execFileSync("tar", ["xzf", archive, "-C", vendor]);
  rmSync(archive);
  writeFileSync(join(vendor, "version"), `${SHA256}\n`);
}

if (!existsSync(join(shared, "libmoonshine.dylib")) || !existsSync(join(shared, "version")) || readFileSync(join(shared, "version"), "utf8").trim() !== WHEEL_SHA256) {
  rmSync(shared, { recursive: true, force: true });
  mkdirSync(shared, { recursive: true });
  console.log("Fetching Moonshine Voice's shared library from PyPI");
  const res = await fetch(WHEEL);
  if (!res.ok) throw new Error(`The package could not be fetched: ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const sum = createHash("sha256").update(bytes).digest("hex");
  if (sum !== WHEEL_SHA256) throw new Error(`The package is not the one expected: its SHA-256 is ${sum}`);
  const wheel = join(shared, "moonshine_voice.whl");
  writeFileSync(wheel, bytes);
  execFileSync("unzip", ["-q", "-o", "-j", wheel, "moonshine_voice/libmoonshine.dylib", "moonshine_voice/libonnxruntime.1.23.2.dylib", "-d", shared]);
  rmSync(wheel);
  writeFileSync(join(shared, "version"), `${WHEEL_SHA256}\n`);
}

mkdirSync(dirname(out), { recursive: true });
execFileSync("clang++", [
  "-std=c++17", "-O2", "-arch", "arm64", "-w", "-mmacosx-version-min=15.0",
  "-I", join(lib, "include"), join(here, "speech.cpp"), join(here, "speak.cpp"),
  "-L", shared, "-lmoonshine", "-Wl,-rpath,@executable_path",
  "-o", out,
], { stdio: "inherit" });
console.log(`Built ${out}`);
