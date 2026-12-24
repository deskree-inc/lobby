// lobby-desk on Linux with X11 (ADR 0095): XInput's raw motion says when the pointer pushes against a side, a grab
// takes the mouse and keyboard, and XTest moves them.
#include <X11/Xlib.h>
#include <X11/XKBlib.h>
#include <X11/extensions/XInput2.h>
#include <X11/extensions/XTest.h>
#include <X11/extensions/Xrandr.h>
#include <sys/select.h>
#include <time.h>
#include <unistd.h>
#include "screens.h"
#include "desk_linux.h"

static Display *d;
static Window root;
static Cursor blank;
static int g_watch, g_grabbed, xi;
static unsigned g_open;
static double g_heard;
static int pin_x, pin_y;
static char g_local[256], g_there[256], g_down[256];
static unsigned g_local_buttons, g_buttons;

static double now_ms(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000.0 + t.tv_nsec / 1e6; }

static void read_screens(void) {
  int n = 0;
  XRRMonitorInfo *m = XRRGetMonitors(d, root, True, &n);
  no_screens();
  for (int i = 0; i < n; i++) add_box(m[i].x, m[i].y, m[i].width, m[i].height);
  if (m) XRRFreeMonitors(m);
  if (g_count == 0) add_box(0, 0, DisplayWidth(d, DefaultScreen(d)), DisplayHeight(d, DefaultScreen(d)));
}
static Spot pointer_at(unsigned *buttons) {
  Window r, c;
  int x = 0, y = 0, wx, wy;
  unsigned mask = 0;
  XQueryPointer(d, root, &r, &c, &x, &y, &wx, &wy, &mask);
  if (buttons) *buttons = mask & (Button1Mask | Button2Mask | Button3Mask);
  Spot p = {x, y};
  return p;
}
static int hid_of_code(int keycode) {
  for (int i = 0; i < KEY_COUNT; i++) if (KEYS[i].ev == keycode - 8) return KEYS[i].hid;
  return -1;
}

static void release(int side, double at) {
  if (!g_grabbed) return;
  g_grabbed = 0;
  Spot p = {pin_x, pin_y};
  if (side != SIDE_NONE) p = inside(side, at);
  XWarpPointer(d, None, root, 0, 0, 0, 0, (int)p.x, (int)p.y);
  XUngrabKeyboard(d, CurrentTime);
  XUngrabPointer(d, CurrentTime);
  XFlush(d);
  g_last_hit = now_ms();
}
static void grab(void) {
  if (g_grabbed || !g_watch) return;
  // A menu that is open holds the mouse: try for a moment, then leave everything as it was.
  int mouse = 1, keys = 1;
  for (int i = 0; i < 15 && (mouse || keys); i++) {
    if (mouse) mouse = XGrabPointer(d, root, False, ButtonPressMask | ButtonReleaseMask | PointerMotionMask, GrabModeAsync, GrabModeAsync, None, blank, CurrentTime) != GrabSuccess;
    if (!mouse && keys) keys = XGrabKeyboard(d, root, False, GrabModeAsync, GrabModeAsync, CurrentTime) != GrabSuccess;
    if (mouse || keys) usleep(10000);
  }
  if (mouse || keys) { XUngrabPointer(d, CurrentTime); XUngrabKeyboard(d, CurrentTime); XFlush(d); say("let-go"); return; }
  g_grabbed = 1;
  g_heard = now_ms();
  memset(g_local, 0, sizeof g_local);
  memset(g_there, 0, sizeof g_there);
  g_local_buttons = 0;
  char down[32];
  XQueryKeymap(d, down);
  for (int c = 8; c < 256; c++) { int hid = down[c / 8] & (1 << (c % 8)) ? hid_of_code(c) : -1; if (hid >= 0) g_local[hid] = 1; }
  pin_x = (int)(g_screens[0].x + g_screens[0].w / 2);
  pin_y = (int)(g_screens[0].y + g_screens[0].h / 2);
  XWarpPointer(d, None, root, 0, 0, 0, 0, pin_x, pin_y);
  XFlush(d);
}

static void grabbed_event(XEvent *e) {
  if (e->type == MotionNotify) {
    // Every move is told from the pin, and the pointer put back on it. The way there is one of these too.
    static int warping = 1;
    int x = e->xmotion.x_root, y = e->xmotion.y_root;
    XEvent next;
    while (XCheckTypedEvent(d, MotionNotify, &next)) { x = next.xmotion.x_root; y = next.xmotion.y_root; }
    if (x == pin_x && y == pin_y) { warping = 0; return; }
    if (warping) return;
    say_pair("m", x - pin_x, y - pin_y);
    XWarpPointer(d, None, root, 0, 0, 0, 0, pin_x, pin_y);
    XFlush(d);
  } else if (e->type == ButtonPress || e->type == ButtonRelease) {
    int b = (int)e->xbutton.button, down = e->type == ButtonPress;
    if (b >= 4 && b <= 7) { if (down) say_pair("w", b == 6 ? -120 : b == 7 ? 120 : 0, b == 4 ? 120 : b == 5 ? -120 : 0); }
    else if (b <= 3) say_pair("b", b, down);
    else if (b == 8 || b == 9) say_pair("b", b - 4, down);
  } else if (e->type == KeyPress || e->type == KeyRelease) {
    int hid = hid_of_code((int)e->xkey.keycode), down = e->type == KeyPress;
    if (hid < 0) return;
    if (g_local[hid]) { if (!down) g_local[hid] = 0; return; }   // pressed before the grab: not the other computer's
    say_pair("k", hid, !down ? 0 : g_there[hid] ? 2 : 1);
    g_there[hid] = (char)down;
  }
}
static void raw_motion(const XIRawEvent *e) {
  double dx = 0, dy = 0;
  const double *v = e->valuators.values;
  for (int i = 0; i < 2 && i < e->valuators.mask_len * 8; i++) if (XIMaskIsSet(e->valuators.mask, i)) { if (i == 0) dx = *v; else dy = *v; v++; }
  unsigned held = 0;
  Spot p = pointer_at(&held);
  // A device that says where and not how far (a tablet, a virtual machine) is read from where the pointer went.
  static Spot was;
  if (dx > 300 || dy > 300 || dx < -300 || dy < -300) { dx = p.x - was.x; dy = p.y - was.y; }
  was = p;
  if (g_open && !held) push(p, dx, dy, g_open, now_ms());
}

static void move(int dx, int dy) {
  Spot to = moved(pointer_at(NULL), dx, dy);
  XTestFakeMotionEvent(d, -1, (int)to.x, (int)to.y, CurrentTime);
  if (!g_buttons) push(to, dx, dy, 15, now_ms());
}
static void button(int n, int down) {
  if (n < 1 || n > 5 || down == (int)((g_buttons >> n) & 1)) return;
  if (down) g_buttons |= 1u << n; else g_buttons &= ~(1u << n);
  XTestFakeButtonEvent(d, (unsigned)(n > 3 ? n + 4 : n), down, CurrentTime);
}
static void click(unsigned b, int times) { while (times-- > 0) { XTestFakeButtonEvent(d, b, True, CurrentTime); XTestFakeButtonEvent(d, b, False, CurrentTime); } }
static void wheel(int x, int y) {
  static int rx, ry;
  rx += x; ry += y;
  int nx = rx / 120, ny = ry / 120;
  rx -= nx * 120; ry -= ny * 120;
  click(ny > 0 ? 4 : 5, abs(ny));
  click(nx > 0 ? 7 : 6, abs(nx));
}
static void key(int hid, int state) {
  const Key *k = key_by_hid(hid);
  if (!k || hid > 255 || k->ev < 0 || state == 2) return;       // X repeats a held key by itself
  if (g_down[hid] == (state != 0)) return;
  g_down[hid] = state != 0;
  XTestFakeKeyEvent(d, (unsigned)(k->ev + 8), state != 0, CurrentTime);
}
static void let_go(void) {
  for (int h = 0; h < 256; h++) if (g_down[h]) key(h, 0);
  for (int n = 1; n <= 5; n++) button(n, 0);
}

static void heard(const char *text) {
  Line l;
  if (read_line(text, &l) < 1) return;
  g_heard = now_ms();
  if (!strcmp(l.word, "open")) g_open = sides_of(l.a);
  else if (!strcmp(l.word, "grab")) grab();
  else if (!strcmp(l.word, "release")) release(l.a[0] ? side_of(l.a) : SIDE_NONE, atof(l.b));
  else if (g_watch) return;
  else if (!strcmp(l.word, "enter")) {
    int side = side_of(l.a);
    if (side == SIDE_NONE) return;
    Spot p = inside(side, atof(l.b));
    XTestFakeMotionEvent(d, -1, (int)p.x, (int)p.y, CurrentTime);
    XResetScreenSaver(d);
    g_last_hit = g_heard;
  } else if (!strcmp(l.word, "m")) move(atoi(l.a), atoi(l.b));
  else if (!strcmp(l.word, "b")) button(atoi(l.a), atoi(l.b) != 0);
  else if (!strcmp(l.word, "w")) wheel(atoi(l.a), atoi(l.b));
  else if (!strcmp(l.word, "k")) key(atoi(l.a), atoi(l.b));
  else if (!strcmp(l.word, "leave")) let_go();
  XFlush(d);
}

static int on_error(Display *display, XErrorEvent *e) { (void)display; (void)e; return 0; }

int run_x11(int watch) {
  g_watch = watch;
  d = XOpenDisplay(NULL);
  if (!d) { say("failed Lobby could not reach this computer's screen."); return 1; }
  XSetErrorHandler(on_error);
  root = DefaultRootWindow(d);
  int event, error, major = 2, minor = 2, rr = 0, rr_error;
  if (!XTestQueryExtension(d, &event, &error, &(int){0}, &(int){0}) || !XQueryExtension(d, "XInputExtension", &xi, &event, &error) || XIQueryVersion(d, &major, &minor) != Success) {
    say("failed This screen lacks what Lobby needs to share the mouse.");
    return 1;
  }
  if (XRRQueryExtension(d, &rr, &rr_error)) XRRSelectInput(d, root, RRScreenChangeNotifyMask);
  read_screens();
  if (watch) {
    char none[1] = {0};
    XColor black = {0};
    Pixmap p = XCreateBitmapFromData(d, root, none, 1, 1);
    blank = XCreatePixmapCursor(d, p, p, &black, &black, 0, 0);
    XFreePixmap(d, p);
    XkbSetDetectableAutoRepeat(d, True, NULL);
    unsigned char bits[XIMaskLen(XI_LASTEVENT)] = {0};
    XISetMask(bits, XI_RawMotion);
    XIEventMask mask = {XIAllMasterDevices, sizeof bits, bits};
    XISelectEvents(d, root, &mask, 1);
  } else XTestGrabControl(d, True);                              // moves even while a menu holds the mouse
  XSync(d, False);
  say("ready");

  static char in[4096];
  size_t have = 0;
  for (;;) {
    while (XPending(d)) {
      XEvent e;
      XNextEvent(d, &e);
      if (e.type == GenericEvent && e.xcookie.extension == xi && XGetEventData(d, &e.xcookie)) {
        if (e.xcookie.evtype == XI_RawMotion && !g_grabbed) raw_motion((const XIRawEvent *)e.xcookie.data);
        XFreeEventData(d, &e.xcookie);
      } else if (rr && e.type == rr + RRScreenChangeNotify) { XRRUpdateConfiguration(&e); read_screens(); }
      else if (e.type == MappingNotify) XRefreshKeyboardMapping(&e.xmapping);
      else if (g_grabbed) grabbed_event(&e);
    }
    fd_set set;
    FD_ZERO(&set);
    FD_SET(0, &set);
    FD_SET(ConnectionNumber(d), &set);
    struct timeval wait = {0, 500000};
    int n = select(ConnectionNumber(d) + 1, &set, NULL, NULL, &wait);
    if (n > 0 && FD_ISSET(0, &set)) {
      ssize_t got = read(0, in + have, sizeof in - 1 - have);
      if (got <= 0) break;
      have += (size_t)got;
      in[have] = 0;
      char *from = in;
      for (char *end = strchr(from, '\n'); end; end = strchr(from, '\n')) { *end = 0; heard(from); from = end + 1; }
      have -= (size_t)(from - in);
      memmove(in, from, have);
      if (have == sizeof in - 1) break;                          // no line is this long
    }
    if (g_grabbed && now_ms() - g_heard > SILENCE_MS) { release(SIDE_NONE, 0); say("let-go"); }
  }
  release(SIDE_NONE, 0);
  let_go();
  XSync(d, False);
  XCloseDisplay(d);
  return 0;
}
