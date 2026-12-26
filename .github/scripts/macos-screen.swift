// Gives a macOS runner a screen that Lobby's window fits: `swift .github/scripts/macos-screen.swift`. The runner's own
// is so low that macOS opens the window shorter than the 748 points Lobby asks for (src/main/index.ts), and the tests
// that measure the window, or drag to Home's last rows, fail there and nowhere else. For a build machine only.
import CoreGraphics

let display = CGMainDisplayID()
let before = "\(CGDisplayPixelsWide(display)) x \(CGDisplayPixelsHigh(display))"
let modes = (CGDisplayCopyAllDisplayModes(display, nil) as? [CGDisplayMode] ?? []).filter { $0.isUsableForDesktopGUI() }
let fits = modes.filter { $0.width >= 1440 && $0.height >= 900 }.min { $0.width * $0.height < $1.width * $1.height }
guard let mode = fits else {
  fatalError("No screen of 1440 x 900 or more. It is \(before), and offers \(modes.map { "\($0.width) x \($0.height)" })")
}
var config: CGDisplayConfigRef?
guard CGBeginDisplayConfiguration(&config) == .success,
      CGConfigureDisplayWithDisplayMode(config, display, mode, nil) == .success,
      CGCompleteDisplayConfiguration(config, .forSession) == .success else { fatalError("The screen kept its size, \(before)") }
print("The screen was \(before) and is \(CGDisplayPixelsWide(display)) x \(CGDisplayPixelsHigh(display))")
