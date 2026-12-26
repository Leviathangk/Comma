/* Native regression test: page_keys.c's Windows half against a stand-in for the system's keyboard, focus and timers (run
 * on any system). The focus in a child of the app's window is a page's; the keyboard goes back to the window once
 * asked for.
 *
 *   cc -std=gnu11 -Wall -Wextra -Werror page_keys_win_test.c -o /tmp/page_keys_win_test && /tmp/page_keys_win_test
 */
#include <stdint.h>
#include <stdio.h>

typedef struct Window *HWND;
struct Window {
  HWND parent;
  uint32_t pid;
};
typedef unsigned UINT;
typedef uintptr_t UINT_PTR;
typedef uint32_t DWORD;
typedef struct {
  DWORD cbSize;
  HWND hwndFocus;
} GUITHREADINFO;
#define CALLBACK
#define GA_ROOT 2
typedef void (*Told)(HWND, UINT, UINT_PTR, DWORD);

static HWND focus;
static Told timers[8];

static int GetGUIThreadInfo(DWORD thread, GUITHREADINFO *gi) {
  gi->hwndFocus = focus;
  return thread == 0 && gi->cbSize == sizeof *gi;
}
static HWND GetAncestor(HWND w, UINT kind) {
  while (kind == GA_ROOT && w->parent) w = w->parent;
  return w;
}
static DWORD GetWindowThreadProcessId(HWND w, DWORD *pid) { return *pid = w->pid; }
static DWORD GetCurrentProcessId(void) { return 7; }
static HWND SetFocus(HWND w) { return focus = w; }
static UINT_PTR SetTimer(HWND w, UINT_PTR id, UINT ms, Told told) {
  (void)w, (void)id, (void)ms;
  for (int i = 1; i < 8; i++)
    if (!timers[i]) return timers[i] = told, (UINT_PTR)i;
  return 0;
}
static int KillTimer(HWND w, UINT_PTR id) { return (void)w, timers[id] = 0, 1; }
static int tick(void) {
  int n = 0;
  for (int i = 1; i < 8; i++)
    if (timers[i]) timers[i](0, 0x113, (UINT_PTR)i, 0), n++;
  return n;
}

#define PAGE_KEYS_WIN_TEST
#include "page_keys.c"

static int bad;
static void is(int got, int want, const char *what) {
  if (got != want) {
    printf("%s: %d, not %d\n", what, got, want);
    bad = 1;
  }
}

int main(void) {
  struct Window app = {0, 7}, host = {&app, 7}, page = {&host, 9}, other = {0, 9}, inside = {&other, 9};
  is(comma_page_has_keys(), 0, "no window has the keyboard");
  focus = &app;
  is(comma_page_has_keys(), 0, "the canvas");
  focus = &inside;
  is(comma_page_has_keys(), 0, "a child of another app's window");
  focus = &page;
  is(comma_page_has_keys(), 1, "a page");
  comma_app_takes_keys();
  is(focus == &page, 1, "the keyboard stays till what is under way is done");
  is(tick(), 1, "then it is asked for");
  is(focus == &app, 1, "and is the app's");
  is(tick(), 0, "once");
  focus = &other;
  comma_app_takes_keys();
  tick();
  is(focus == &other, 1, "another app's keyboard is left alone");
  puts(bad ? "FAILED" : "ok");
  return bad;
}
