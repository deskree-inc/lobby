// lobby-desk on macOS (ADR 0095): an event tap reads the mouse and keyboard, and posted events move them. Both need the
// person to allow Lobby under System Settings › Privacy & Security › Accessibility; until then it says needs-access and
// looks again each second.
#include <ApplicationServices/ApplicationServices.h>
#include <IOKit/hidsystem/IOLLEvent.h>
#include <IOKit/pwr_mgt/IOPMLib.h>
#include <dispatch/dispatch.h>
#include <dlfcn.h>
#include <math.h>
#include "screens.h"

static int g_watch, g_grabbed, g_ready;
static unsigned g_open;
static CFMachPortRef g_tap;
static CGEventSourceRef g_source;
static CFAbsoluteTime g_heard;
static char g_local[256];                  // keys that went down before the grab: their way up is the system's
static char g_down[256];                   // keys this program is holding down
static int g_buttons;                      // a bit a button this program is holding down
static int g_local_buttons;                // and one a button the person holds here
static CGEventFlags g_flags;
static int g_clicks;
static CFAbsoluteTime g_click_at;
static CGPoint g_click_where;

static void read_screens(void) {
  CGDirectDisplayID ids[MAX_SCREENS];
  uint32_t count = 0;
  CGGetActiveDisplayList(MAX_SCREENS, ids, &count);
  no_screens();
  for (uint32_t i = 0; i < count; i++) { CGRect r = CGDisplayBounds(ids[i]); add_box(r.origin.x, r.origin.y, r.size.width, r.size.height); }
}
static void screens_changed(CGDirectDisplayID id, CGDisplayChangeSummaryFlags flags, void *info) { (void)id; (void)flags; (void)info; read_screens(); }
static double now_ms(void) { return CFAbsoluteTimeGetCurrent() * 1000; }
static Spot spot(CGPoint p) { Spot s = {p.x, p.y}; return s; }
static CGPoint point(Spot s) { return CGPointMake(s.x, s.y); }

static CGPoint pointer(void) {
  CGEventRef e = CGEventCreate(NULL);
  CGPoint p = CGEventGetLocation(e);
  CFRelease(e);
  return p;
}
// macOS moves the pointer a moment after a move is posted, so moves that arrive together would each start from the same
// old place and all but the last be lost. The last place posted counts until the moves pause; then the system's does,
// which also knows what the person at this Mac did.
static CGPoint g_put;
static CFAbsoluteTime g_put_at;
static void put(CGPoint p) { g_put = p; g_put_at = CFAbsoluteTimeGetCurrent(); }
static CGPoint pointer_now(void) { return CFAbsoluteTimeGetCurrent() - g_put_at < 0.2 ? g_put : pointer(); }

// Hiding the pointer from a program with no window needs the connection's own say-so. The two calls are not in a
// header; without them the pointer only stays where it was, so they are looked up and may be missing.
static void hide_pointer(int hide) {
  static int hidden, asked;
  if (!asked) {
    asked = 1;
    int (*connection)(void) = (int (*)(void))dlsym(RTLD_DEFAULT, "_CGSDefaultConnection");
    int (*set)(int, int, CFStringRef, CFTypeRef) = (int (*)(int, int, CFStringRef, CFTypeRef))dlsym(RTLD_DEFAULT, "CGSSetConnectionProperty");
    if (connection && set) set(connection(), connection(), CFSTR("SetsCursorInBackground"), kCFBooleanTrue);
  }
  if (hide == hidden) return;
  hidden = hide;
  if (hide) CGDisplayHideCursor(kCGDirectMainDisplay); else CGDisplayShowCursor(kCGDirectMainDisplay);
}

static void grab(void) {
  if (g_grabbed || !g_watch) return;
  g_grabbed = 1;
  g_heard = CFAbsoluteTimeGetCurrent();
  CGAssociateMouseAndMouseCursorPosition(false);
  hide_pointer(1);
}
static void release(int side, double at) {
  if (!g_grabbed) return;
  g_grabbed = 0;
  if (side != SIDE_NONE) CGWarpMouseCursorPosition(point(inside(side, at)));
  CGAssociateMouseAndMouseCursorPosition(true);
  hide_pointer(0);
  g_last_hit = now_ms();
}

static int hid_of_mac(int code) {
  for (int i = 0; i < KEY_COUNT; i++) if (KEYS[i].mac == code) return KEYS[i].hid;
  return -1;
}
static CGEventFlags device_bit(int hid) {
  switch (hid) {
    case 0xE0: return NX_DEVICELCTLKEYMASK; case 0xE1: return NX_DEVICELSHIFTKEYMASK; case 0xE2: return NX_DEVICELALTKEYMASK; case 0xE3: return NX_DEVICELCMDKEYMASK;
    case 0xE4: return NX_DEVICERCTLKEYMASK; case 0xE5: return NX_DEVICERSHIFTKEYMASK; case 0xE6: return NX_DEVICERALTKEYMASK; case 0xE7: return NX_DEVICERCMDKEYMASK;
  }
  return 0;
}
static CGEventFlags plain_bit(int hid) {
  switch (hid) {
    case 0xE0: case 0xE4: return kCGEventFlagMaskControl; case 0xE1: case 0xE5: return kCGEventFlagMaskShift;
    case 0xE2: case 0xE6: return kCGEventFlagMaskAlternate; case 0xE3: case 0xE7: return kCGEventFlagMaskCommand;
  }
  return 0;
}

static CGEventRef tapped(CGEventTapProxy proxy, CGEventType type, CGEventRef e, void *info) {
  (void)proxy; (void)info;
  if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
    if (g_grabbed) { release(SIDE_NONE, 0); say("let-go"); }
    CGEventTapEnable(g_tap, true);
    return e;
  }
  switch (type) {
    case kCGEventMouseMoved: case kCGEventLeftMouseDragged: case kCGEventRightMouseDragged: case kCGEventOtherMouseDragged: {
      int dx = (int)CGEventGetIntegerValueField(e, kCGMouseEventDeltaX), dy = (int)CGEventGetIntegerValueField(e, kCGMouseEventDeltaY);
      if (g_grabbed) { if (dx || dy) say_pair("m", dx, dy); return NULL; }
      if (g_open && !g_local_buttons) push(spot(CGEventGetLocation(e)), dx, dy, g_open, now_ms());
      return e;
    }
    case kCGEventLeftMouseDown: case kCGEventLeftMouseUp: case kCGEventRightMouseDown: case kCGEventRightMouseUp: case kCGEventOtherMouseDown: case kCGEventOtherMouseUp: {
      int n = (int)CGEventGetIntegerValueField(e, kCGMouseEventButtonNumber);     // 0 left, 1 right, 2 middle, 3 back, 4 forward
      int down = type == kCGEventLeftMouseDown || type == kCGEventRightMouseDown || type == kCGEventOtherMouseDown;
      if (n > 4) return g_grabbed ? NULL : e;
      if (!g_grabbed) { if (down) g_local_buttons |= 1 << n; else g_local_buttons &= ~(1 << n); return e; }
      if (!down && (g_local_buttons & (1 << n))) { g_local_buttons &= ~(1 << n); return e; }
      say_pair("b", n == 1 ? 3 : n == 2 ? 2 : n + 1, down);                       // out: 1 left, 2 middle, 3 right, 4 back, 5 forward
      return NULL;
    }
    case kCGEventScrollWheel: {
      if (!g_grabbed) return e;
      int smooth = CGEventGetIntegerValueField(e, kCGScrollWheelEventIsContinuous) != 0;
      int y = smooth ? 3 * (int)CGEventGetIntegerValueField(e, kCGScrollWheelEventPointDeltaAxis1) : 120 * (int)CGEventGetIntegerValueField(e, kCGScrollWheelEventDeltaAxis1);
      int x = smooth ? 3 * (int)CGEventGetIntegerValueField(e, kCGScrollWheelEventPointDeltaAxis2) : 120 * (int)CGEventGetIntegerValueField(e, kCGScrollWheelEventDeltaAxis2);
      if (x || y) say_pair("w", -x, y);
      return NULL;
    }
    case kCGEventKeyDown: case kCGEventKeyUp: case kCGEventFlagsChanged: {
      int hid = hid_of_mac((int)CGEventGetIntegerValueField(e, kCGKeyboardEventKeycode));
      if (hid < 0) return g_grabbed ? NULL : e;
      int down = type == kCGEventKeyDown;
      if (type == kCGEventFlagsChanged) {
        if (hid == 0x39) {                                                        // Caps Lock says only that it changed
          if (g_grabbed) { say_pair("k", hid, 1); say_pair("k", hid, 0); return NULL; }
          return e;
        }
        down = (CGEventGetFlags(e) & device_bit(hid)) != 0;
      }
      if (!g_grabbed) { g_local[hid] = (char)down; return e; }
      if (g_local[hid]) { if (!down) g_local[hid] = 0; return e; }
      say_pair("k", hid, !down ? 0 : CGEventGetIntegerValueField(e, kCGKeyboardEventAutorepeat) ? 2 : 1);
      return NULL;
    }
    default: return e;
  }
}

static void post_mouse(CGEventType type, CGPoint p, CGMouseButton button, int clicks, double dx, double dy) {
  CGEventRef e = CGEventCreateMouseEvent(g_source, type, p, button);
  if (!e) return;
  CGEventSetFlags(e, g_flags);
  if (clicks) CGEventSetIntegerValueField(e, kCGMouseEventClickState, clicks);
  CGEventSetIntegerValueField(e, kCGMouseEventDeltaX, (int64_t)dx);
  CGEventSetIntegerValueField(e, kCGMouseEventDeltaY, (int64_t)dy);
  CGEventPost(kCGHIDEventTap, e);
  CFRelease(e);
}
static CGEventType move_type(void) {
  return g_buttons & 1 ? kCGEventLeftMouseDragged : g_buttons & 2 ? kCGEventRightMouseDragged : g_buttons ? kCGEventOtherMouseDragged : kCGEventMouseMoved;
}
static CGMouseButton move_button(void) {
  for (int n = 0; n < 5; n++) if (g_buttons & (1 << n)) return (CGMouseButton)n;
  return kCGMouseButtonLeft;
}
static void move(int dx, int dy) {
  Spot to = moved(spot(pointer_now()), dx, dy);
  put(point(to));
  post_mouse(move_type(), point(to), move_button(), 0, dx, dy);
  if (!g_buttons) push(to, dx, dy, 15, now_ms());
}
static void button(int wire, int down) {
  int n = wire == 3 ? 1 : wire == 2 ? 2 : wire - 1;
  if (wire < 1 || wire > 5 || down == ((g_buttons >> n) & 1)) return;
  CGPoint p = pointer_now();
  CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
  if (down) {
    g_clicks = now - g_click_at < 0.5 && hypot(p.x - g_click_where.x, p.y - g_click_where.y) < 5 ? g_clicks + 1 : 1;
    g_click_at = now;
    g_click_where = p;
    g_buttons |= 1 << n;
  } else g_buttons &= ~(1 << n);
  CGEventType type = n == 0 ? (down ? kCGEventLeftMouseDown : kCGEventLeftMouseUp) : n == 1 ? (down ? kCGEventRightMouseDown : kCGEventRightMouseUp)
    : (down ? kCGEventOtherMouseDown : kCGEventOtherMouseUp);
  post_mouse(type, p, (CGMouseButton)n, g_clicks, 0, 0);
}
static void wheel(int x, int y) {
  static int rx, ry;
  rx += x; ry += y;
  int px = rx / 3, py = ry / 3;
  rx -= px * 3; ry -= py * 3;
  if (!px && !py) return;
  CGEventRef e = CGEventCreateScrollWheelEvent(g_source, kCGScrollEventUnitPixel, 2, py, -px);
  if (!e) return;
  CGEventSetFlags(e, g_flags);
  CGEventPost(kCGHIDEventTap, e);
  CFRelease(e);
}
static void key(int hid, int state) {
  const Key *k = key_by_hid(hid);
  if (!k || k->mac < 0 || hid > 255) return;
  int down = state != 0;
  if (hid == 0x39) { if (state == 1) g_flags ^= kCGEventFlagMaskAlphaShift; return; }    // posted Caps Lock does nothing on a Mac: letters carry it instead
  if (!down && !g_down[hid]) return;
  CGEventFlags bit = plain_bit(hid);
  if (bit) {
    if (state == 2) return;
    g_down[hid] = (char)down;
    for (int h = 0xE0; h <= 0xE7; h++) g_flags &= ~(plain_bit(h) | device_bit(h));
    for (int h = 0xE0; h <= 0xE7; h++) if (g_down[h]) g_flags |= plain_bit(h) | device_bit(h);
  } else g_down[hid] = (char)down;
  CGEventRef e = CGEventCreateKeyboardEvent(g_source, (CGKeyCode)k->mac, down);
  if (!e) return;
  // What the key brings of its own (arrows and F keys carry a flag) with the modifiers held from the other computer.
  CGEventFlags own = CGEventGetFlags(e) & (kCGEventFlagMaskNumericPad | kCGEventFlagMaskSecondaryFn);
  if (bit) CGEventSetType(e, kCGEventFlagsChanged);
  CGEventSetFlags(e, own | g_flags);
  if (state == 2) CGEventSetIntegerValueField(e, kCGKeyboardEventAutorepeat, 1);
  CGEventPost(kCGHIDEventTap, e);
  CFRelease(e);
}
static void let_go(void) {
  for (int h = 0; h < 256; h++) if (g_down[h]) key(h, 0);
  for (int n = 1; n <= 5; n++) button(n, 0);
  g_flags &= ~kCGEventFlagMaskAlphaShift;
}

static void heard(const char *text) {
  Line l;
  if (read_line(text, &l) < 1) return;
  g_heard = CFAbsoluteTimeGetCurrent();
  if (!g_ready) { if (!strcmp(l.word, "open")) g_open = sides_of(l.a); return; }
  if (!strcmp(l.word, "open")) g_open = sides_of(l.a);
  else if (!strcmp(l.word, "grab")) grab();
  else if (!strcmp(l.word, "release")) release(l.a[0] ? side_of(l.a) : SIDE_NONE, atof(l.b));
  else if (g_watch) return;
  else if (!strcmp(l.word, "enter")) {
    static IOPMAssertionID awake;
    IOPMAssertionDeclareUserActivity(CFSTR("Lobby shares a mouse"), kIOPMUserActiveLocal, &awake);   // wakes a dark screen
    int side = side_of(l.a);
    if (side == SIDE_NONE) return;
    CGPoint p = point(inside(side, atof(l.b)));
    CGWarpMouseCursorPosition(p);
    put(p);
    post_mouse(kCGEventMouseMoved, p, kCGMouseButtonLeft, 0, 0, 0);
    g_last_hit = now_ms();
  } else if (!strcmp(l.word, "m")) move(atoi(l.a), atoi(l.b));
  else if (!strcmp(l.word, "b")) button(atoi(l.a), atoi(l.b) != 0);
  else if (!strcmp(l.word, "w")) wheel(atoi(l.a), atoi(l.b));
  else if (!strcmp(l.word, "k")) key(atoi(l.a), atoi(l.b));
  else if (!strcmp(l.word, "leave")) let_go();
}

static int begin(void) {
  if (!AXIsProcessTrusted()) return 0;
  if (g_watch) {
    CGEventMask mask = CGEventMaskBit(kCGEventMouseMoved) | CGEventMaskBit(kCGEventLeftMouseDragged) | CGEventMaskBit(kCGEventRightMouseDragged) | CGEventMaskBit(kCGEventOtherMouseDragged)
      | CGEventMaskBit(kCGEventLeftMouseDown) | CGEventMaskBit(kCGEventLeftMouseUp) | CGEventMaskBit(kCGEventRightMouseDown) | CGEventMaskBit(kCGEventRightMouseUp)
      | CGEventMaskBit(kCGEventOtherMouseDown) | CGEventMaskBit(kCGEventOtherMouseUp) | CGEventMaskBit(kCGEventScrollWheel)
      | CGEventMaskBit(kCGEventKeyDown) | CGEventMaskBit(kCGEventKeyUp) | CGEventMaskBit(kCGEventFlagsChanged);
    g_tap = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap, kCGEventTapOptionDefault, mask, tapped, NULL);
    if (!g_tap) return 0;
    CFRunLoopSourceRef src = CFMachPortCreateRunLoopSource(NULL, g_tap, 0);
    CFRunLoopAddSource(CFRunLoopGetMain(), src, kCFRunLoopCommonModes);
    CFRelease(src);
  }
  g_ready = 1;
  say("ready");
  return 1;
}

static void tick(CFRunLoopTimerRef timer, void *info) {
  (void)timer; (void)info;
  if (!g_ready) begin();
  // The person took the permission back: the tap no longer hears, so the mouse must not stay held.
  else if (!AXIsProcessTrusted()) { release(SIDE_NONE, 0); let_go(); exit(0); }
  if (g_grabbed && CFAbsoluteTimeGetCurrent() - g_heard > SILENCE_MS / 1000.0) { release(SIDE_NONE, 0); say("let-go"); }
}

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  g_watch = !strcmp(argv[1], "watch");
  read_screens();
  CGDisplayRegisterReconfigurationCallback(screens_changed, NULL);
  CGSetLocalEventsSuppressionInterval(0);                    // a warp must not freeze the mouse for a quarter second
  g_source = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
  if (g_source) CGEventSourceSetLocalEventsSuppressionInterval(g_source, 0);
  if (!begin()) {
    say("needs-access");
    // macOS's own question, once a start: it names Lobby, whose program this is.
    const void *keys[] = {kAXTrustedCheckOptionPrompt}, *values[] = {kCFBooleanTrue};
    CFDictionaryRef ask = CFDictionaryCreate(NULL, keys, values, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    AXIsProcessTrustedWithOptions(ask);
    CFRelease(ask);
  }
  CFRunLoopTimerRef timer = CFRunLoopTimerCreate(NULL, CFAbsoluteTimeGetCurrent() + 1, 1, 0, 0, tick, NULL);
  CFRunLoopAddTimer(CFRunLoopGetMain(), timer, kCFRunLoopCommonModes);
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
    char text[256];
    while (fgets(text, sizeof text, stdin)) {
      char *copy = strdup(text);
      dispatch_async(dispatch_get_main_queue(), ^{ heard(copy); free(copy); });
    }
    dispatch_async(dispatch_get_main_queue(), ^{ release(SIDE_NONE, 0); let_go(); exit(0); });
  });
  CFRunLoopRun();
  return 0;
}
