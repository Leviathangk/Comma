// The keyboard in a web page of this app (keys.pion), macOS, Windows and Linux; 0 and nothing on every other system.
//
// Whether a page has it: the key window's first responder is a WKWebView or stands in one; on Windows the focus is in a
// child of the app's window (a WebView2's: the canvas is the window itself); on Linux the active window's focus is a
// WebKitWebView or in one. Invar asks the app about a page's shortcuts before the page and does not say that it is one.
//
// The keyboard taken back from the page: a field of the app's that gets the focus takes it by itself (Invar's), Settings
// opens with none. Once what is under way is done: the window's focus moving is told to the app at once.

#include <stdint.h>

#if defined(__APPLE__) && !defined(PAGE_KEYS_WIN_TEST) && !defined(PAGE_KEYS_LINUX_TEST)
#include <dispatch/dispatch.h>
#include <objc/message.h>
#include <objc/runtime.h>

#define PK_ASK(o, name) ((id(*)(id, SEL))objc_msgSend)((o), sel_registerName(name))

int32_t comma_page_keys_in(id window) {
  id web = (id)objc_getClass("WKWebView"), view = (id)objc_getClass("NSView");
  if (!window || !web || !view) return 0;
  SEL kind = sel_registerName("isKindOfClass:");
  for (id r = PK_ASK(window, "firstResponder"); r && ((BOOL(*)(id, SEL, id))objc_msgSend)(r, kind, view);
       r = PK_ASK(r, "superview"))
    if (((BOOL(*)(id, SEL, id))objc_msgSend)(r, kind, web)) return 1;
  return 0;
}

int32_t comma_page_has_keys(void) {
  id app = (id)objc_getClass("NSApplication");
  return app ? comma_page_keys_in(PK_ASK(PK_ASK(app, "sharedApplication"), "keyWindow")) : 0;
}

// The canvas of `window` (Invar's, beside the views that hold its pages) made its first responder where a page is.
void comma_app_takes_keys_in(id window) {
  if (!comma_page_keys_in(window)) return;
  id views = PK_ASK(PK_ASK(window, "contentView"), "subviews"), page = PK_ASK(window, "firstResponder");
  unsigned long n = ((unsigned long(*)(id, SEL))objc_msgSend)(views, sel_registerName("count"));
  for (unsigned long i = 0; i < n; i++) {
    id v = ((id(*)(id, SEL, unsigned long))objc_msgSend)(views, sel_registerName("objectAtIndex:"), i);
    if (((BOOL(*)(id, SEL, id))objc_msgSend)(page, sel_registerName("isDescendantOf:"), v)) continue;
    if (!((BOOL(*)(id, SEL))objc_msgSend)(v, sel_registerName("acceptsFirstResponder"))) continue;
    (void)((BOOL(*)(id, SEL, id))objc_msgSend)(window, sel_registerName("makeFirstResponder:"), v);
    return;
  }
}

static void pk_take(void *none) {
  (void)none;
  id app = (id)objc_getClass("NSApplication");
  if (app) comma_app_takes_keys_in(PK_ASK(PK_ASK(app, "sharedApplication"), "keyWindow"));
}

void comma_app_takes_keys(void) { dispatch_async_f(dispatch_get_main_queue(), NULL, pk_take); }
#elif defined(_WIN32) || defined(PAGE_KEYS_WIN_TEST)
#ifndef PAGE_KEYS_WIN_TEST
#include <windows.h>
#endif

// The app's window a page of has the keyboard, NULL where none has. (The thread in front asked, not this one: a page's
// window is of WebView2's own process.)
static HWND pk_page_window(void) {
  GUITHREADINFO gi = {0};
  gi.cbSize = sizeof gi;
  if (!GetGUIThreadInfo(0, &gi) || !gi.hwndFocus) return NULL;
  HWND root = GetAncestor(gi.hwndFocus, GA_ROOT);
  DWORD pid = 0;
  if (!root || root == gi.hwndFocus) return NULL;
  GetWindowThreadProcessId(root, &pid);
  return pid == GetCurrentProcessId() ? root : NULL;
}

int32_t comma_page_has_keys(void) { return pk_page_window() != NULL; }

static void CALLBACK pk_take(HWND window, UINT message, UINT_PTR timer, DWORD now) {
  (void)window, (void)message, (void)now;
  KillTimer(NULL, timer);
  HWND app = pk_page_window();
  if (app) SetFocus(app);
}

void comma_app_takes_keys(void) { SetTimer(NULL, 0, 0, pk_take); }
#elif defined(__linux__) || defined(PAGE_KEYS_LINUX_TEST)
#include <stddef.h>

// GTK's and GLib's, found in the program (Invar's host brings them): nothing of theirs is needed to build this.
#ifndef PAGE_KEYS_LINUX_TEST
#include <dlfcn.h>
static void *pk_symbol(const char *name) {
  static void *program;
  if (!program) program = dlopen(NULL, RTLD_NOW);
  return program ? dlsym(program, name) : NULL;
}
#endif

typedef struct PkList {
  void *data;
  struct PkList *next, *prev;
} PkList;  // GList

static struct {
  int asked, found;
  PkList *(*toplevels)(void);
  void (*list_free)(PkList *);
  int (*is_active)(void *);
  void *(*focus)(void *);
  void *(*parent)(void *);
  void *(*first)(void *);
  void *(*next)(void *);
  int (*focusable)(void *);
  int (*grab)(void *);
  size_t (*type)(const char *);
  int (*is_a)(void *, size_t);
  unsigned (*later)(unsigned, int (*)(void *), void *);
} pk;

static int pk_ready(void) {
  if (pk.asked) return pk.found;
  pk.asked = 1;
#define PK_FIND(field, name) ((*(void **)&pk.field = pk_symbol(name)) != NULL)
  pk.found = PK_FIND(toplevels, "gtk_window_list_toplevels") && PK_FIND(list_free, "g_list_free") &&
             PK_FIND(is_active, "gtk_window_is_active") && PK_FIND(focus, "gtk_window_get_focus") &&
             PK_FIND(parent, "gtk_widget_get_parent") && PK_FIND(first, "gtk_widget_get_first_child") &&
             PK_FIND(next, "gtk_widget_get_next_sibling") && PK_FIND(focusable, "gtk_widget_get_focusable") &&
             PK_FIND(grab, "gtk_widget_grab_focus") && PK_FIND(type, "g_type_from_name") &&
             PK_FIND(is_a, "g_type_check_instance_is_a") && PK_FIND(later, "g_timeout_add");
  return pk.found;
}

// The active window whose keyboard a page has, NULL where none has. (With no page made yet, WebKit's type is not known
// and GTK is asked nothing.)
static void *pk_page_window(void) {
  size_t web = pk_ready() ? pk.type("WebKitWebView") : 0;
  if (!web) return NULL;
  void *window = NULL;
  PkList *all = pk.toplevels();
  for (PkList *l = all; l && !window; l = l->next)
    if (pk.is_active(l->data)) window = l->data;
  pk.list_free(all);
  for (void *w = window ? pk.focus(window) : NULL; w; w = pk.parent(w))
    if (pk.is_a(w, web)) return window;
  return NULL;
}

int32_t comma_page_has_keys(void) { return pk_page_window() != NULL; }

// Invar's canvas in `w`: the GL area that takes the focus, beside the views that hold its pages.
static void *pk_canvas(void *w, size_t area, size_t web) {
  if (pk.is_a(w, web)) return NULL;
  if (pk.is_a(w, area) && pk.focusable(w)) return w;
  for (void *kid = pk.first(w); kid; kid = pk.next(kid)) {
    void *found = pk_canvas(kid, area, web);
    if (found) return found;
  }
  return NULL;
}

static int pk_take(void *none) {
  (void)none;
  void *window = pk_page_window();
  size_t area = window ? pk.type("GtkGLArea") : 0;
  void *canvas = area ? pk_canvas(window, area, pk.type("WebKitWebView")) : NULL;
  if (canvas) pk.grab(canvas);
  return 0;
}

void comma_app_takes_keys(void) {
  if (pk_ready()) pk.later(0, pk_take, NULL);
}
#else
int32_t comma_page_has_keys(void) { return 0; }
void comma_app_takes_keys(void) {}
#endif
