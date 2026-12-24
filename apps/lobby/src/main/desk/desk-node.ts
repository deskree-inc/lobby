// The desk with this computer's own parts (ADR 0095): its input program, clipboard, screens, name and saved file.
import { clipboard, ClipboardItem, screen, shell } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { writePrivateSync } from "../private-file";
import type { Clipboard } from "./clip";
import { createDesk, type Desk, type DeskDeps } from "./desk";
import { startInputProgram } from "./input";
import { DESK_PORT } from "./net";
import type { Os } from "./wire";

const FILE = "desk.json";                                      // holds the keys of the person's other computers: 0600
const OS: Partial<Record<NodeJS.Platform, Os>> = { darwin: "mac", win32: "windows", linux: "linux" };
// All the program is given of Lobby's own variables: what finds the screen on Linux, and what Windows programs need.
const ENV = ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XDG_CURRENT_DESKTOP", "DBUS_SESSION_BUS_ADDRESS", "HOME", "SystemRoot"];
const ACCESS = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";

const systemClipboard: Clipboard = {
  async read() {
    const text = await clipboard.readText();
    if (text !== "") return { kind: "text", data: Buffer.from(text, "utf8") };
    const item = (await clipboard.read()).find((i) => i.types.includes("image/png"));
    return item && { kind: "image", data: Buffer.from(await (await item.getType("image/png")).arrayBuffer()) };
  },
  async write(clip) {
    if (clip.kind === "text") await clipboard.writeText(clip.data.toString("utf8"));
    else await clipboard.write([new ClipboardItem({ "image/png": new Blob([new Uint8Array(clip.data)], { type: "image/png" }) })]);
  },
};

export function createDeskHere(deps: { userData: string; appPath: string; port?: number; program?: string } & Pick<DeskDeps, "allowed" | "showCode" | "askJoin">): { desk: Desk; openAccess(): Promise<{ ok: true } | { ok: false; reason: string }> } {
  const os = OS[process.platform];
  const program = deps.program ?? join(deps.appPath, "native", "desk", "build", process.platform === "win32" ? "lobby-desk.exe" : "lobby-desk");
  const runs = os !== undefined && existsSync(program);
  const env = Object.fromEntries(ENV.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]])));
  // Wayland's portal does not say where the screens are, so the program is told.
  const screens = () => screen.getAllDisplays().map(({ bounds: b }) => `${b.x},${b.y},${b.width},${b.height}`).join(";");
  let saved: unknown;
  try {
    saved = JSON.parse(readFileSync(join(deps.userData, FILE), "utf8"));
  } catch {
    saved = undefined;                                         // none yet, or not readable: a new desk
  }
  const desk = createDesk({
    name: () => hostname().replace(/\.(?:local|lan|home)$/iu, ""),
    os: os ?? "linux",
    saved,
    save(content) {
      try {
        writePrivateSync(deps.userData, FILE, content);
      } catch (error) {
        // What was set still holds until Lobby quits. A message from another computer must never stop Lobby.
        console.error("Lobby could not save the desk", error);
      }
    },
    input: runs ? startInputProgram(program, env, (mode) => (mode === "play" && os === "linux" ? [screens()] : [])) : undefined,
    why: "This copy of Lobby cannot share a mouse and keyboard.",
    ...(os === "linux" && process.env.WAYLAND_DISPLAY
      ? { mainWhy: "This Linux desktop uses Wayland, where a program cannot follow the mouse everywhere. It can join another computer, or share its own mouse from an X11 session." } : {}),
    clipboard: systemClipboard,
    port: deps.port ?? DESK_PORT,
    allowed: deps.allowed, showCode: deps.showCode, askJoin: deps.askJoin,
  });
  return {
    desk,
    openAccess: async () => {
      if (process.platform !== "darwin") return { ok: false, reason: "This computer has no such setting." };
      await shell.openExternal(ACCESS);
      return { ok: true };
    },
  };
}
