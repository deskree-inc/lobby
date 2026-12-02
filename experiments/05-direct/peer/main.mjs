// Peer app. Started as: electron peer/main.mjs <host|guest> --room <name> --meet <ws://address:port>
//   [--block-direct] [--rounds 200] [--stun stun:stun.l.google.com:19302]
// Step 4 also runs this file inside a utility process, where it only logs
// typeof RTCPeerConnection and exits.
import { fileURLToPath } from "node:url";
import path from "node:path";

if (process.type === "utility") {
  console.log(`typeof RTCPeerConnection in utility process: ${typeof RTCPeerConnection}`);
  process.exit(0);
}

const { app, BrowserWindow, ipcMain, utilityProcess } = await import("electron");
const os = await import("node:os");
const fs = await import("node:fs");
const here = path.dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2).filter((a) => !a.startsWith("--inspect"));
const role = args.find((a) => a === "host" || a === "guest");
const opt = (name, fallback) => {
  const k = args.indexOf(`--${name}`);
  return k >= 0 ? args[k + 1] : fallback;
};
const room = opt("room", "lobby-exp5");
const meet = opt("meet", "ws://127.0.0.1:8787");
const rounds = opt("rounds", "200");
const stun = opt("stun", "stun:stun.l.google.com:19302");
const block = args.includes("--block-direct");
if (!role) {
  console.error("usage: electron peer/main.mjs <host|guest> --room <name> --meet <ws://address:port> [--block-direct]");
  process.exit(2);
}

// Keep real host candidates in the offer instead of mDNS names, so two peers on
// one machine can find each other. Across two home networks the server-reflexive
// candidates from the address-discovery server are what matter.
app.commandLine.appendSwitch("disable-features", "WebRtcHideLocalIpsWithMdns");
app.dock?.hide();
// Each peer gets its own throwaway profile, so two peers on one machine do not
// fight over the same cache and nothing lands in the real profile.
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), `lobby-exp5-${args[0] ?? "peer"}-`)));

console.log(`typeof RTCPeerConnection in main process: ${typeof RTCPeerConnection}`);

ipcMain.on("log", (_e, line) => console.log(line));
ipcMain.on("done", (_e, code) => {
  app.exit(code);
});

app.whenReady().then(() => {
  const util = utilityProcess.fork(fileURLToPath(import.meta.url), [], { stdio: "inherit" });
  util.on("exit", () => {});

  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      backgroundThrottling: false,
    },
  });
  win.loadFile(path.join(here, "peer.html"), {
    query: { role, room, meet, rounds, stun, block: block ? "1" : "0" },
  });
});
