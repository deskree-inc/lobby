// Draws Lobby's icons from their sources: `pnpm --filter lobby icon`. Run it after changing icon/app.svg or
// icon/tray.svg, and commit what it writes:
//   icon/Lobby.icns                       the app icon the packaged build carries (scripts/package.mjs)
//   icon/dock.png                         the same at 512, set as the Dock icon when Lobby runs from a clone
//   resources/trayTemplate.png, @2x.png   the menu bar mark at 20 x 12 and 40 x 24
//   resources/appIcon.png                 the same 512 image, the window's and the tray's icon on Windows and Linux
//   icon/Lobby.ico                        the app icon of the Windows build, PNG images from 16 to 256
// Each size is drawn straight from the SVG by Playwright, so the small ones stay sharp: in Playwright's own Chromium if
// it is downloaded, else in the Mac's Google Chrome. `iconutil`, part of macOS, packs the .icns. Nothing here ships.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const lobby = join(dirname(fileURLToPath(import.meta.url)), "..");
const icon = join(lobby, "icon");
const resources = join(lobby, "resources");

// The sizes Windows asks an .ico for, each kept as a PNG image inside it (allowed since Windows Vista).
const ICO = [16, 24, 32, 48, 64, 128, 256];

// An .ico file: a 6-byte header, a 16-byte entry per image, then the images. A width or height of 256 is written 0.
function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(([size, png], i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(([, png]) => png)]);
}

// Every file an .iconset holds, by name and pixel size.
const ICONSET = [16, 32, 128, 256, 512].flatMap((s) => [[`icon_${s}x${s}.png`, s], [`icon_${s}x${s}@2x.png`, s * 2]]);

const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
// A page of its own for each size: resizing one page between shots can capture a frame drawn at the old size.
async function draw(svg, width, height = width) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  try {
    const src = `data:image/svg+xml;base64,${svg.toString("base64")}`;
    await page.setContent(`<style>html,body{margin:0;background:transparent}img{display:block}</style><img src="${src}" width="${width}" height="${height}">`);
    await page.locator("img").evaluate((img) => img.decode());
    return await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width, height } });
  } finally {
    await page.close();
  }
}

const set = join(mkdtempSync(join(tmpdir(), "lobby-icon-")), "Lobby.iconset");
try {
  mkdirSync(set);
  const app = readFileSync(join(icon, "app.svg"));
  const tray = readFileSync(join(icon, "tray.svg"));
  for (const [name, size] of ICONSET) writeFileSync(join(set, name), await draw(app, size));
  writeFileSync(join(icon, "dock.png"), readFileSync(join(set, "icon_512x512.png")));
  writeFileSync(join(resources, "appIcon.png"), readFileSync(join(set, "icon_512x512.png")));
  for (const [suffix, scale] of [["", 1], ["@2x", 2]]) {
    writeFileSync(join(resources, `trayTemplate${suffix}.png`), await draw(tray, 20 * scale, 12 * scale));
  }
  const images = [];
  for (const size of ICO) images.push([size, await draw(app, size)]);
  writeFileSync(join(icon, "Lobby.ico"), ico(images));
  // iconutil is part of macOS: elsewhere the .icns is left as it is.
  if (process.platform !== "darwin") {
    console.log("icon: not on macOS, so icon/Lobby.icns was left as it is");
  } else {
    const packed = spawnSync("iconutil", ["-c", "icns", set, "-o", join(icon, "Lobby.icns")], { stdio: "inherit" });
    if (packed.status !== 0) throw new Error("iconutil failed");
  }
} finally {
  await browser.close();
  rmSync(dirname(set), { recursive: true, force: true });
}
console.log(`icon: wrote ${process.platform === "darwin" ? "icon/Lobby.icns, " : ""}icon/Lobby.ico, icon/dock.png, resources/appIcon.png, resources/trayTemplate.png and @2x`);
