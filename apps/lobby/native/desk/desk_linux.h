// The two ways lobby-desk moves the mouse on Linux: X11 (desk_x11.c) and, under Wayland, the desktop's own
// remote-desktop portal (desk_portal.c). desk_linux.c picks one.
#pragma once
int run_x11(int watch);
int run_portal(const char *screens);
