// lobby-desk under Wayland (ADR 0095): the desktop's remote-desktop portal (org.freedesktop.portal.RemoteDesktop) moves
// the mouse and types, once the person has said yes in the desktop's own dialog. The portal never says where the
// pointer is, so it is sent to a corner on the way in and followed from there; Lobby gives where the screens are.
#include <gio/gio.h>
#include <gio/gunixinputstream.h>
#include "screens.h"
#include "desk_linux.h"

#define PORTAL "org.freedesktop.portal.Desktop"
#define OBJECT "/org/freedesktop/portal/desktop"
#define REMOTE "org.freedesktop.portal.RemoteDesktop"

static GDBusConnection *bus;
static GMainLoop *loop;
static char *session;
static int g_ready, g_step;
static Spot g_at;
static char g_down[256];
static unsigned g_buttons;
static double g_restx, g_resty;

static double now_ms(void) { return (double)g_get_monotonic_time() / 1000; }
static void stop(const char *why) { if (why) { printf("failed %s\n", why); fflush(stdout); } g_main_loop_quit(loop); }

static void send(const char *method, GVariant *rest) {
  // rest is the tuple after the session and its empty options.
  GVariantBuilder b;
  g_variant_builder_init(&b, G_VARIANT_TYPE_TUPLE);
  g_variant_builder_add(&b, "o", session);
  g_variant_builder_add_value(&b, g_variant_new_array(G_VARIANT_TYPE("{sv}"), NULL, 0));
  g_variant_ref_sink(rest);
  for (gsize i = 0; i < g_variant_n_children(rest); i++) { GVariant *c = g_variant_get_child_value(rest, i); g_variant_builder_add_value(&b, c); g_variant_unref(c); }
  g_variant_unref(rest);
  g_dbus_connection_call(bus, PORTAL, OBJECT, REMOTE, method, g_variant_builder_end(&b), NULL, G_DBUS_CALL_FLAGS_NONE, -1, NULL, NULL, NULL);
}

static void ask(void);
static void answered(GDBusConnection *c, const char *from, const char *path, const char *iface, const char *signal, GVariant *args, gpointer data) {
  (void)c; (void)from; (void)path; (void)iface; (void)signal; (void)data;
  guint32 code = 2;
  GVariant *results = NULL;
  g_variant_get(args, "(u@a{sv})", &code, &results);
  if (code != 0) {
    // Not again until the person turns sharing on again: a dialog that comes back by itself is worse than none.
    say(code == 1 ? "failed This computer was not allowed to be controlled. Turn sharing off and on to be asked again." : "failed The desktop did not let Lobby move the mouse.");
  } else {
    if (g_step == 1) { g_free(session); session = NULL; g_variant_lookup(results, "session_handle", "s", &session); }
    if (g_step == 3) {
      char *token = NULL;
      if (g_variant_lookup(results, "restore_token", "s", &token)) { printf("keep %s\n", token); g_free(token); }
      g_ready = 1;
      say("ready");
    } else if (session) ask(); else stop("The desktop did not let Lobby move the mouse.");
  }
  g_variant_unref(results);
}
static void called(GObject *source, GAsyncResult *result, gpointer data) {
  (void)data;
  GError *error = NULL;
  GVariant *v = g_dbus_connection_call_finish(G_DBUS_CONNECTION(source), result, &error);
  if (v) { g_variant_unref(v); return; }
  g_error_free(error);
  say("failed This desktop has no way to let another computer move its mouse.");
}

// The three questions the portal wants in turn: a session, which devices, and start, which shows its dialog.
static void ask(void) {
  g_step += 1;
  char token[32];
  snprintf(token, sizeof token, "lobby%d", g_step);
  char *me = g_strdup(g_dbus_connection_get_unique_name(bus) + 1);
  for (char *p = me; *p; p++) if (*p == '.') *p = '_';
  char *path = g_strdup_printf(OBJECT "/request/%s/%s", me, token);
  g_dbus_connection_signal_subscribe(bus, PORTAL, "org.freedesktop.portal.Request", "Response", path, NULL, G_DBUS_SIGNAL_FLAGS_NONE, answered, NULL, NULL);
  GVariantBuilder o;
  g_variant_builder_init(&o, G_VARIANT_TYPE("a{sv}"));
  g_variant_builder_add(&o, "{sv}", "handle_token", g_variant_new_string(token));
  GVariant *args;
  const char *method;
  if (g_step == 1) {
    g_variant_builder_add(&o, "{sv}", "session_handle_token", g_variant_new_string("lobbydesk"));
    method = "CreateSession";
    args = g_variant_new("(a{sv})", &o);
  } else if (g_step == 2) {
    g_variant_builder_add(&o, "{sv}", "types", g_variant_new_uint32(3));           // keyboard and pointer
    g_variant_builder_add(&o, "{sv}", "persist_mode", g_variant_new_uint32(2));    // remembered until the person takes it back
    const char *kept = getenv("LOBBY_DESK_TOKEN");
    if (kept && *kept) g_variant_builder_add(&o, "{sv}", "restore_token", g_variant_new_string(kept));
    method = "SelectDevices";
    args = g_variant_new("(oa{sv})", session, &o);
  } else {
    method = "Start";
    args = g_variant_new("(osa{sv})", session, "", &o);
  }
  g_dbus_connection_call(bus, PORTAL, OBJECT, REMOTE, method, args, NULL, G_DBUS_CALL_FLAGS_NONE, -1, NULL, called, NULL);
  g_free(path);
  g_free(me);
}

static void motion(double dx, double dy) { send("NotifyPointerMotion", g_variant_new("(dd)", dx, dy)); }
static void move(int dx, int dy) {
  Spot to = moved(g_at, dx, dy);
  motion(to.x - g_at.x, to.y - g_at.y);
  g_at = to;
  if (!g_buttons) push(to, dx, dy, 15, now_ms());
}
static void enter(int side, double at) {
  Spot p = inside(side, at);
  motion(-100000, -100000);
  int i = screen_at(g_all.x, g_all.y);                          // the corner it stops in, when a screen is there
  Spot corner = {g_all.x, i < 0 ? g_screens[0].y : g_all.y};
  motion(p.x - corner.x, p.y - corner.y);
  g_at = p;
  g_last_hit = now_ms();
}
static void button(int n, int down) {
  static const int CODES[] = {0, 0x110, 0x112, 0x111, 0x113, 0x114};
  if (n < 1 || n > 5 || down == (int)((g_buttons >> n) & 1)) return;
  if (down) g_buttons |= 1u << n; else g_buttons &= ~(1u << n);
  send("NotifyPointerButton", g_variant_new("(iu)", CODES[n], down ? 1u : 0u));
}
static void wheel(int x, int y) {
  g_restx += x; g_resty += y;
  int nx = (int)(g_restx / 120), ny = (int)(g_resty / 120);
  g_restx -= nx * 120; g_resty -= ny * 120;
  if (ny) send("NotifyPointerAxisDiscrete", g_variant_new("(ui)", 0u, -ny));
  if (nx) send("NotifyPointerAxisDiscrete", g_variant_new("(ui)", 1u, nx));
}
static void key(int hid, int state) {
  const Key *k = key_by_hid(hid);
  if (!k || hid > 255 || k->ev < 0 || state == 2 || g_down[hid] == (state != 0)) return;   // the desktop repeats a held key by itself
  g_down[hid] = state != 0;
  send("NotifyKeyboardKeycode", g_variant_new("(iu)", k->ev, state ? 1u : 0u));
}
static void let_go(void) {
  for (int h = 0; h < 256; h++) if (g_down[h]) key(h, 0);
  for (int n = 1; n <= 5; n++) button(n, 0);
}

static void heard(GObject *source, GAsyncResult *result, gpointer data) {
  (void)data;
  char *text = g_data_input_stream_read_line_finish(G_DATA_INPUT_STREAM(source), result, NULL, NULL);
  if (!text) { if (g_ready) let_go(); stop(NULL); return; }
  Line l;
  if (read_line(text, &l) > 0 && g_ready) {
    if (!strcmp(l.word, "enter")) { int side = side_of(l.a); if (side != SIDE_NONE) enter(side, atof(l.b)); }
    else if (!strcmp(l.word, "m")) move(atoi(l.a), atoi(l.b));
    else if (!strcmp(l.word, "b")) button(atoi(l.a), atoi(l.b) != 0);
    else if (!strcmp(l.word, "w")) wheel(atoi(l.a), atoi(l.b));
    else if (!strcmp(l.word, "k")) key(atoi(l.a), atoi(l.b));
    else if (!strcmp(l.word, "leave")) let_go();
  }
  g_free(text);
  g_data_input_stream_read_line_async(G_DATA_INPUT_STREAM(source), G_PRIORITY_DEFAULT, NULL, heard, NULL);
}
static void closed(GDBusConnection *c, const char *from, const char *path, const char *iface, const char *signal, GVariant *args, gpointer data) {
  (void)c; (void)from; (void)iface; (void)signal; (void)args; (void)data;
  if (session && !strcmp(path, session)) stop(NULL);            // the person ended it from the desktop
}

int run_portal(const char *screens) {
  no_screens();
  for (const char *p = screens; p && *p; p = strchr(p, ';') ? strchr(p, ';') + 1 : NULL) {
    double x, y, w, h;
    if (sscanf(p, "%lf,%lf,%lf,%lf", &x, &y, &w, &h) == 4) add_box(x, y, w, h);
  }
  if (g_count == 0) { say("failed Lobby could not tell where this computer's screens are."); return 1; }
  bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, NULL);
  if (!bus) { say("failed This desktop has no way to let another computer move its mouse."); return 1; }
  loop = g_main_loop_new(NULL, FALSE);
  g_dbus_connection_signal_subscribe(bus, PORTAL, "org.freedesktop.portal.Session", "Closed", NULL, NULL, G_DBUS_SIGNAL_FLAGS_NONE, closed, NULL, NULL);
  say("needs-access");
  ask();
  GInputStream *in = g_unix_input_stream_new(0, FALSE);
  g_data_input_stream_read_line_async(g_data_input_stream_new(in), G_PRIORITY_DEFAULT, NULL, heard, NULL);
  g_main_loop_run(loop);
  g_dbus_connection_flush_sync(bus, NULL, NULL);
  return 0;
}
