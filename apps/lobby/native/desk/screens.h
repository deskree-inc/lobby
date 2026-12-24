// Where this computer's screens are and which outer side the pointer pushes against, the same on every system.
#pragma once
#include "desk.h"

#define MAX_SCREENS 16
typedef struct { double x, y, w, h; } Box;
typedef struct { double x, y; } Spot;
static Box g_screens[MAX_SCREENS];
static int g_count;
static Box g_all;

static inline double least(double a, double b) { return a < b ? a : b; }
static inline double most(double a, double b) { return a > b ? a : b; }
static inline double between(double v, double low, double high) { return most(low, least(v, high)); }
static inline void no_screens(void) { g_count = 0; }
static inline void add_box(double x, double y, double w, double h) {
  if (g_count == MAX_SCREENS || w < 8 || h < 8) return;
  Box b = {x, y, w, h};
  if (g_count == 0) g_all = b;
  else {
    double right = most(g_all.x + g_all.w, x + w), bottom = most(g_all.y + g_all.h, y + h);
    g_all.x = least(g_all.x, x); g_all.y = least(g_all.y, y);
    g_all.w = right - g_all.x; g_all.h = bottom - g_all.y;
  }
  g_screens[g_count++] = b;
}
static inline int screen_at(double x, double y) {
  for (int i = 0; i < g_count; i++) { Box b = g_screens[i]; if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) return i; }
  return -1;
}
// The side with no screen beyond it that a move of dx, dy from p pushes against, and how far along that side p is.
static inline int pushed_side(Spot p, double dx, double dy) {
  if (dx < 0 && screen_at(p.x - 2, p.y) < 0) return SIDE_LEFT;
  if (dx > 0 && screen_at(p.x + 2, p.y) < 0) return SIDE_RIGHT;
  if (dy < 0 && screen_at(p.x, p.y - 2) < 0) return SIDE_UP;
  if (dy > 0 && screen_at(p.x, p.y + 2) < 0) return SIDE_DOWN;
  return SIDE_NONE;
}
static inline double along(Spot p, int side) {
  return side == SIDE_LEFT || side == SIDE_RIGHT ? (p.y - g_all.y) / g_all.h : (p.x - g_all.x) / g_all.w;
}
// Says so, at most once every HIT_MS, when that side is among `sides`. now is in milliseconds.
static double g_last_hit;
static inline void push(Spot p, double dx, double dy, unsigned sides, double now) {
  int side = pushed_side(p, dx, dy);
  if (side == SIDE_NONE || !(sides & (1u << side)) || now - g_last_hit < HIT_MS) return;
  g_last_hit = now;
  say_hit(side, along(p, side));
}
// The spot just inside a side: on the screen nearest to `at` along it, and of those the one furthest out.
static inline Spot inside(int side, double at) {
  double x = g_all.x + clamp01(at) * g_all.w, y = g_all.y + clamp01(at) * g_all.h, cheapest = 1e18;
  int wide = side == SIDE_LEFT || side == SIDE_RIGHT;
  Spot best = {x, y};
  for (int i = 0; i < g_count; i++) {
    Box b = g_screens[i];
    double right = b.x + b.w, bottom = b.y + b.h;
    Spot p;
    p.x = wide ? (side == SIDE_LEFT ? b.x + 3 : right - 4) : between(x, b.x + 3, right - 4);
    p.y = wide ? between(y, b.y + 3, bottom - 4) : (side == SIDE_UP ? b.y + 3 : bottom - 4);
    double out = side == SIDE_LEFT ? b.x - g_all.x : side == SIDE_RIGHT ? g_all.x + g_all.w - right : side == SIDE_UP ? b.y - g_all.y : g_all.y + g_all.h - bottom;
    double off = wide ? p.y - y : p.x - x;
    double cost = (off < 0 ? -off : off) * 4 + out;
    if (cost < cheapest) { cheapest = cost; best = p; }
  }
  return best;
}
// Where a move from p ends: on a screen, sliding along the side of the one it is on.
static inline Spot moved(Spot p, double dx, double dy) {
  Spot to = {p.x + dx, p.y + dy};
  int i = screen_at(p.x, p.y);
  if (screen_at(to.x, to.y) >= 0 || i < 0) return to;
  Box b = g_screens[i];
  to.x = between(to.x, b.x, b.x + b.w - 1);
  to.y = between(to.y, b.y, b.y + b.h - 1);
  return to;
}
