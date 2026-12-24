// lobby-desk on Windows (ADR 0095): low-level hooks read the mouse and keyboard, and SendInput moves them. Windows
// lets no program that is not an administrator's move the mouse over a window that is, nor on its sign-in and
// permission screens: there it stays put.
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#include <windows.h>
#include "screens.h"

#define OURS ((ULONG_PTR)0x10BB1DE5)        // marks what this program sends, so it never reads itself
#define WM_HEARD (WM_APP + 1)
#define WM_OVER (WM_APP + 2)

static DWORD g_main;
static bool g_watch, g_grabbed;
static unsigned g_open;
static ULONGLONG g_heard;
static char g_local[256], g_down[256], g_there[256];   // held here before the grab; held by this program; held on the other computer
static int g_buttons, g_local_buttons;
static POINT g_pin, g_back;
static HWND g_cover;

static BOOL CALLBACK add_screen(HMONITOR, HDC, LPRECT r, LPARAM) { add_box(r->left, r->top, r->right - r->left, r->bottom - r->top); return TRUE; }
static void read_screens() {
  no_screens();
  EnumDisplayMonitors(NULL, NULL, add_screen, 0);
  if (g_count == 0) add_box(0, 0, GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
}
static double now_ms() { return (double)GetTickCount64(); }
static Spot spot(POINT p) { Spot s = {(double)p.x, (double)p.y}; return s; }
static POINT point(Spot s) { POINT p = {(LONG)s.x, (LONG)s.y}; return p; }

// A small, all but clear window under the held pointer, whose class has no pointer of its own: that hides it.
static void cover(bool on) {
  if (!g_cover) return;
  if (on) SetWindowPos(g_cover, HWND_TOPMOST, g_pin.x - 20, g_pin.y - 20, 40, 40, SWP_NOACTIVATE | SWP_SHOWWINDOW);
  else ShowWindow(g_cover, SW_HIDE);
}
static void grab() {
  if (g_grabbed || !g_watch) return;
  GetCursorPos(&g_back);
  g_pin.x = GetSystemMetrics(SM_CXSCREEN) / 2;
  g_pin.y = GetSystemMetrics(SM_CYSCREEN) / 2;
  SetCursorPos(g_pin.x, g_pin.y);
  g_grabbed = true;
  g_heard = GetTickCount64();
  memset(g_there, 0, sizeof g_there);
  cover(true);
}
static void release(int side, double at) {
  if (!g_grabbed) return;
  g_grabbed = false;
  cover(false);
  POINT p = side == SIDE_NONE ? g_back : point(inside(side, at));
  SetCursorPos(p.x, p.y);
  g_last_hit = now_ms();
}

static LRESULT CALLBACK on_mouse(int code, WPARAM what, LPARAM l) {
  const MSLLHOOKSTRUCT *e = (const MSLLHOOKSTRUCT *)l;
  if (code != HC_ACTION || e->dwExtraInfo == OURS) return CallNextHookEx(NULL, code, what, l);
  if (what == WM_MOUSEMOVE) {
    if (g_grabbed) {
      // The pointer is pinned, so each move is told from the pin.
      POINT at;
      GetCursorPos(&at);
      int dx = e->pt.x - at.x, dy = e->pt.y - at.y;
      if (dx || dy) say_pair("m", dx, dy);
      return 1;
    }
    POINT was;
    GetCursorPos(&was);
    int dx = e->pt.x - was.x, dy = e->pt.y - was.y;
    if (g_open && !g_local_buttons) push(moved(spot(was), dx, dy), dx, dy, g_open, now_ms());
    return CallNextHookEx(NULL, code, what, l);
  }
  if (what == WM_MOUSEWHEEL || what == WM_MOUSEHWHEEL) {
    if (!g_grabbed) return CallNextHookEx(NULL, code, what, l);
    int by = (short)HIWORD(e->mouseData);
    say_pair("w", what == WM_MOUSEHWHEEL ? by : 0, what == WM_MOUSEWHEEL ? by : 0);
    return 1;
  }
  int n = what == WM_LBUTTONDOWN || what == WM_LBUTTONUP ? 1 : what == WM_MBUTTONDOWN || what == WM_MBUTTONUP ? 2 : what == WM_RBUTTONDOWN || what == WM_RBUTTONUP ? 3
    : what == WM_XBUTTONDOWN || what == WM_XBUTTONUP ? (HIWORD(e->mouseData) == XBUTTON1 ? 4 : 5) : 0;
  if (n == 0) return CallNextHookEx(NULL, code, what, l);
  bool down = what == WM_LBUTTONDOWN || what == WM_MBUTTONDOWN || what == WM_RBUTTONDOWN || what == WM_XBUTTONDOWN;
  if (!g_grabbed || (!down && (g_local_buttons & (1 << n)))) {
    if (down) g_local_buttons |= 1 << n; else g_local_buttons &= ~(1 << n);
    return CallNextHookEx(NULL, code, what, l);
  }
  say_pair("b", n, down);
  return 1;
}

static int hid_of_scan(int scan) {
  for (int i = 0; i < KEY_COUNT; i++) if (KEYS[i].win == scan) return KEYS[i].hid;
  return -1;
}
static LRESULT CALLBACK on_key(int code, WPARAM what, LPARAM l) {
  const KBDLLHOOKSTRUCT *e = (const KBDLLHOOKSTRUCT *)l;
  if (code != HC_ACTION || e->dwExtraInfo == OURS) return CallNextHookEx(NULL, code, what, l);
  bool down = !(e->flags & LLKHF_UP);
  int scan = (int)(e->scanCode & 0xff) | (e->flags & LLKHF_EXTENDED ? 0x100 : 0);
  if (e->vkCode == VK_PAUSE) scan = -2;                         // Pause and Num Lock share a scan code
  if (e->vkCode == VK_NUMLOCK) scan = 0x145;
  if (e->vkCode == VK_RSHIFT) scan = 0x36;                      // sent with the extended mark
  // AltGr comes with a left Ctrl the keyboard never sent.
  if (e->vkCode == VK_LCONTROL && (e->scanCode & 0x200)) return g_grabbed ? 1 : CallNextHookEx(NULL, code, what, l);
  int hid = scan == -2 ? 0x48 : hid_of_scan(scan);
  if (hid < 0) return g_grabbed ? 1 : CallNextHookEx(NULL, code, what, l);
  if (!g_grabbed) { g_local[hid] = down; return CallNextHookEx(NULL, code, what, l); }
  if (g_local[hid]) { if (!down) g_local[hid] = 0; return CallNextHookEx(NULL, code, what, l); }
  say_pair("k", hid, !down ? 0 : g_there[hid] ? 2 : 1);
  g_there[hid] = down;
  return 1;
}

static void send_mouse(DWORD flags, int x, int y, DWORD data) {
  INPUT i = {};
  i.type = INPUT_MOUSE;
  i.mi.dx = x; i.mi.dy = y; i.mi.mouseData = data; i.mi.dwFlags = flags; i.mi.dwExtraInfo = OURS;
  SendInput(1, &i, sizeof i);
}
static void go(POINT p) {
  int left = GetSystemMetrics(SM_XVIRTUALSCREEN), top = GetSystemMetrics(SM_YVIRTUALSCREEN), w = GetSystemMetrics(SM_CXVIRTUALSCREEN), h = GetSystemMetrics(SM_CYVIRTUALSCREEN);
  // Windows wants 0 to 65535 across all screens; half a pixel more lands on the pixel meant.
  send_mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, (int)(((p.x - left) + 0.5) * 65536 / w), (int)(((p.y - top) + 0.5) * 65536 / h), 0);
}
static void move(int dx, int dy) {
  POINT p;
  if (!GetCursorPos(&p)) return;
  Spot to = moved(spot(p), dx, dy);
  go(point(to));
  if (!g_buttons) push(to, dx, dy, 15, now_ms());
}
static void button(int n, bool down) {
  if (n < 1 || n > 5 || down == ((g_buttons >> n & 1) != 0)) return;
  if (down) g_buttons |= 1 << n; else g_buttons &= ~(1 << n);
  // Windows counts buttons after they are swapped for a left-handed person; what is sent is swapped again.
  if (GetSystemMetrics(SM_SWAPBUTTON) && (n == 1 || n == 3)) n = 4 - n;
  DWORD flags = n == 1 ? (down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP) : n == 2 ? (down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP)
    : n == 3 ? (down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP) : (down ? MOUSEEVENTF_XDOWN : MOUSEEVENTF_XUP);
  send_mouse(flags, 0, 0, n == 4 ? XBUTTON1 : n == 5 ? XBUTTON2 : 0);
}
static void key(int hid, int state) {
  if (hid < 0 || hid > 255 || (state == 0 && !g_down[hid])) return;
  INPUT i = {};
  i.type = INPUT_KEYBOARD;
  i.ki.dwExtraInfo = OURS;
  const Key *k = key_by_hid(hid);
  if (hid == 0x48) i.ki.wVk = VK_PAUSE;                         // its scan code is three bytes long
  else if (!k || k->win < 0) return;
  else { i.ki.wScan = (WORD)(k->win & 0xff); i.ki.dwFlags = KEYEVENTF_SCANCODE | (k->win & 0x100 ? KEYEVENTF_EXTENDEDKEY : 0); }
  if (state == 0) i.ki.dwFlags |= KEYEVENTF_KEYUP;
  g_down[hid] = state != 0;
  SendInput(1, &i, sizeof i);
}
static void let_go() {
  for (int h = 0; h < 256; h++) if (g_down[h]) key(h, 0);
  for (int n = 1; n <= 5; n++) button(n, false);
}

static void heard(const char *text) {
  Line l;
  if (read_line(text, &l) < 1) return;
  g_heard = GetTickCount64();
  if (!strcmp(l.word, "open")) g_open = sides_of(l.a);
  else if (!strcmp(l.word, "grab")) grab();
  else if (!strcmp(l.word, "release")) release(l.a[0] ? side_of(l.a) : SIDE_NONE, atof(l.b));
  else if (g_watch) return;
  else if (!strcmp(l.word, "enter")) { int side = side_of(l.a); if (side != SIDE_NONE) { go(point(inside(side, atof(l.b)))); g_last_hit = now_ms(); } }
  else if (!strcmp(l.word, "m")) move(atoi(l.a), atoi(l.b));
  else if (!strcmp(l.word, "b")) button(atoi(l.a), atoi(l.b) != 0);
  else if (!strcmp(l.word, "w")) { int x = atoi(l.a), y = atoi(l.b); if (y) send_mouse(MOUSEEVENTF_WHEEL, 0, 0, (DWORD)y); if (x) send_mouse(MOUSEEVENTF_HWHEEL, 0, 0, (DWORD)x); }
  else if (!strcmp(l.word, "k")) key(atoi(l.a), atoi(l.b));
  else if (!strcmp(l.word, "leave")) let_go();
}

static DWORD WINAPI listen_to_lobby(LPVOID) {
  char text[256];
  while (fgets(text, sizeof text, stdin)) PostThreadMessageA(g_main, WM_HEARD, 0, (LPARAM)_strdup(text));
  PostThreadMessageA(g_main, WM_OVER, 0, 0);
  return 0;
}
static LRESULT CALLBACK on_window(HWND w, UINT m, WPARAM a, LPARAM b) {
  if (m == WM_DISPLAYCHANGE) read_screens();
  if (m == WM_SETCURSOR) { SetCursor(NULL); return TRUE; }
  if (m == WM_MOUSEACTIVATE) return MA_NOACTIVATE;
  return DefWindowProcA(w, m, a, b);
}

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  g_watch = !strcmp(argv[1], "watch");
  // Per monitor, version 2: every number here is a real pixel. Looked up, as older headers lack it.
  typedef BOOL(WINAPI * Aware)(HANDLE);
  Aware aware = (Aware)(void *)GetProcAddress(GetModuleHandleA("user32.dll"), "SetProcessDpiAwarenessContext");
  if (!aware || !aware((HANDLE)-4)) SetProcessDPIAware();
  read_screens();
  g_main = GetCurrentThreadId();
  MSG m;
  PeekMessageA(&m, NULL, WM_USER, WM_USER, PM_NOREMOVE);       // makes the queue before anything is posted to it
  HINSTANCE self = GetModuleHandleA(NULL);
  WNDCLASSA c = {};
  c.lpfnWndProc = on_window;
  c.hInstance = self;
  c.lpszClassName = "LobbyDesk";
  RegisterClassA(&c);
  g_cover = CreateWindowExA(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED, "LobbyDesk", "", WS_POPUP, 0, 0, 40, 40, NULL, NULL, self, NULL);
  if (g_cover) SetLayeredWindowAttributes(g_cover, 0, 1, LWA_ALPHA);
  SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS);   // Windows drops a hook that answers late
  HHOOK mouse = NULL, keys = NULL;
  if (g_watch) {
    mouse = SetWindowsHookExA(WH_MOUSE_LL, on_mouse, self, 0);
    keys = SetWindowsHookExA(WH_KEYBOARD_LL, on_key, self, 0);
    if (!mouse || !keys) { say("failed Windows did not let Lobby follow the mouse and keyboard."); return 1; }
  }
  CreateThread(NULL, 0, listen_to_lobby, NULL, 0, NULL);
  SetTimer(NULL, 0, 500, NULL);
  say("ready");
  while (GetMessageA(&m, NULL, 0, 0) > 0) {
    if (m.hwnd == NULL && m.message == WM_HEARD) { heard((char *)m.lParam); free((void *)m.lParam); }
    else if (m.hwnd == NULL && m.message == WM_OVER) break;
    else if (m.message == WM_TIMER) { if (g_grabbed && GetTickCount64() - g_heard > SILENCE_MS) { release(SIDE_NONE, 0); say("let-go"); } }
    else DispatchMessageA(&m);
  }
  release(SIDE_NONE, 0);
  let_go();
  if (mouse) UnhookWindowsHookEx(mouse);
  if (keys) UnhookWindowsHookEx(keys);
  return 0;
}
