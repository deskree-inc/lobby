// Draws Lobby's icons from their sources: `pnpm --filter lobby icon`. Run it after changing icon/app.svg or
// icon/tray.svg, and commit what it writes:
//   icon/Lobby.icns                       the app icon the packaged build carries (scripts/package.mjs)
//   icon/dock.png                         the same at 512, set as the Dock icon when Lobby runs from a clone
//   resources/trayTemplate.png, @2x.png   the menu bar mark at 20 x 12 and 40 x 24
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

// Every file an .iconset holds, by name and pixel size.
const ICONSET = [16, 32, 128, 256, 512].flatMap((s) => [[`icon_${s}x${s}.png`, s], [`icon_${s}x${s}@2x.png`, s * 2]]);

const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
// A page of its own for each size: resizing one page between shots can capture a frame drawn at the old size.
async function draw(svgFile, width, height = width) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  try {
    const src = `data:image/svg+xml;base64,${readFileSync(svgFile).toString("base64")}`;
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
  for (const [name, size] of ICONSET) writeFileSync(join(set, name), await draw(join(icon, "app.svg"), size));
  writeFileSync(join(icon, "dock.png"), await draw(join(icon, "app.svg"), 512));
  writeFileSync(join(resources, "trayTemplate.png"), await draw(join(icon, "tray.svg"), 20, 12));
  writeFileSync(join(resources, "trayTemplate@2x.png"), await draw(join(icon, "tray.svg"), 40, 24));
  const packed = spawnSync("iconutil", ["-c", "icns", set, "-o", join(icon, "Lobby.icns")], { stdio: "inherit" });
  if (packed.status !== 0) throw new Error("iconutil failed");
} finally {
  await browser.close();
  rmSync(dirname(set), { recursive: true, force: true });
}
console.log("icon: wrote icon/Lobby.icns, icon/dock.png, resources/trayTemplate.png and @2x");
