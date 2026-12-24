#include "desk.h"
#include "desk_linux.h"

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  int watch = !strcmp(argv[1], "watch");
  const char *wayland = getenv("WAYLAND_DISPLAY");
  if (wayland && *wayland) {
    // Wayland lets no program follow the mouse outside its own window.
    if (watch) { say("failed Under Wayland this computer can join another one, but not share its own mouse."); return 1; }
    return run_portal(argc > 2 ? argv[2] : "");
  }
  return run_x11(watch);
}
