/* Native regression test: page_keys.c's Linux half against a stand-in for GTK's windows and widgets (run on any system).
 * The active window's focus in a web view, or in what one holds, is a page's; the canvas beside it is not. The keyboard
 * goes back to that window's canvas once asked for.
 *
 *   cc -std=gnu11 -Wall -Wextra -Werror page_keys_linux_test.c -o /tmp/page_keys_linux_test && /tmp/page_keys_linux_test
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { BOX = 1, AREA, WEB };
typedef struct Widget {
  int type, focusable, active;
  struct Widget *parent, *first, *next, *focus;
} Widget;
typedef struct List {
  void *data;
  struct List *next, *prev;
} List;

static Widget *windows[2];
static int webkit, asked, lists;
static int (*timer)(void *);

static List *list_toplevels(void) {
  List *all = NULL;
  asked++, lists++;
  for (int i = 1; i >= 0; i--) {
    List *l = calloc(1, sizeof *l);
    l->data = windows[i], l->next = all, all = l;
  }
  return all;
}
static void list_free(List *l) {
  lists--;
  while (l) {
    List *next = l->next;
    free(l), l = next;
  }
}
static int is_active(Widget *w) { return w->active; }
static Widget *get_focus(Widget *w) { return w->focus; }
static Widget *get_parent(Widget *w) { return w->parent; }
static Widget *get_first(Widget *w) { return w->first; }
static Widget *get_next(Widget *w) { return w->next; }
static int get_focusable(Widget *w) { return w->focusable; }
static int grab_focus(Widget *w) {
  Widget *top = w;
  while (top->parent) top = top->parent;
  top->focus = w;
  return 1;
}
static size_t type_from_name(const char *name) {
  if (!strcmp(name, "WebKitWebView")) return webkit ? WEB : 0;
  return !strcmp(name, "GtkGLArea") ? AREA : 0;
}
static int is_a(Widget *w, size_t type) { return (size_t)w->type == type; }
static unsigned timeout_add(unsigned ms, int (*f)(void *), void *data) {
  (void)ms, (void)data;
  timer = f;
  return 1;
}
static int tick(void) {
  int (*f)(void *) = timer;
  timer = NULL;
  return f ? f(NULL) : -1;
}

static void *pk_symbol(const char *name) {
  const struct {
    const char *name;
    void *at;
  } all[] = {{"gtk_window_list_toplevels", (void *)list_toplevels},
             {"g_list_free", (void *)list_free},
             {"gtk_window_is_active", (void *)is_active},
             {"gtk_window_get_focus", (void *)get_focus},
             {"gtk_widget_get_parent", (void *)get_parent},
             {"gtk_widget_get_first_child", (void *)get_first},
             {"gtk_widget_get_next_sibling", (void *)get_next},
             {"gtk_widget_get_focusable", (void *)get_focusable},
             {"gtk_widget_grab_focus", (void *)grab_focus},
             {"g_type_from_name", (void *)type_from_name},
             {"g_type_check_instance_is_a", (void *)is_a},
             {"g_timeout_add", (void *)timeout_add}};
  for (size_t i = 0; i < sizeof all / sizeof *all; i++)
    if (!strcmp(name, all[i].name)) return all[i].at;
  return NULL;
}

#define PAGE_KEYS_LINUX_TEST
#include "page_keys.c"

static int bad;
static void is(int got, int want, const char *what) {
  if (got != want) {
    printf("%s: %d, not %d\n", what, got, want);
    bad = 1;
  }
}

static void put(Widget *in, Widget *w) {
  w->parent = in, w->next = in->first, in->first = w;
}

int main(void) {
  // (as Invar's host lays a window out: an overlay of what holds the pages, the canvas over it)
  Widget win = {.type = BOX}, overlay = {.type = BOX}, under = {.type = BOX}, canvas = {.type = AREA, .focusable = 1};
  Widget page = {.type = WEB, .focusable = 1}, drawn = {.type = AREA, .focusable = 1}, picture = {.type = AREA};
  Widget other = {.type = BOX}, others = {.type = AREA, .focusable = 1};
  put(&win, &overlay), put(&overlay, &canvas), put(&overlay, &under), put(&under, &picture), put(&under, &page);
  put(&page, &drawn), put(&other, &others);
  windows[0] = &other, windows[1] = &win;

  win.focus = &canvas, win.active = 1;
  is(comma_page_has_keys(), 0, "no page made yet");
  is(asked, 0, "and GTK asked nothing");
  webkit = 1;
  is(comma_page_has_keys(), 0, "the canvas beside a page");
  win.focus = NULL;
  is(comma_page_has_keys(), 0, "nothing has the focus");
  win.focus = &page;
  is(comma_page_has_keys(), 1, "a page");
  win.focus = &drawn;
  is(comma_page_has_keys(), 1, "what a page holds");
  win.active = 0;
  is(comma_page_has_keys(), 0, "no window in use");
  other.active = 1, other.focus = &others;
  is(comma_page_has_keys(), 0, "another window in use");

  comma_app_takes_keys();
  is(tick(), 0, "asked once");
  is(win.focus == &drawn, 1, "the page of a window not in use keeps its focus");
  other.active = 0, win.active = 1;
  comma_app_takes_keys();
  is(win.focus == &drawn, 1, "the keyboard stays till what is under way is done");
  is(tick(), 0, "asked once");
  is(win.focus == &canvas, 1, "then it is the canvas's");
  is(comma_page_has_keys(), 0, "and no page's");
  is(lists, 0, "every list let go");
  puts(bad ? "FAILED" : "ok");
  return bad;
}
