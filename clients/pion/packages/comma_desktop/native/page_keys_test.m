/* Native regression test: page_keys.c in a window of its own (macOS). The keyboard in a web view, or in what a web view
 * holds, is a page's; in the window itself or in another view beside the page it is not. The keyboard taken
 * back from a page is the canvas's.
 *
 *   clang -fobjc-arc -Wall -Wextra -Werror page_keys_test.m page_keys.c -framework Cocoa -framework WebKit \
 *     -o /tmp/page_keys_test && /tmp/page_keys_test
 */
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#include <stdio.h>

int32_t comma_page_keys_in(NSWindow *window);
int32_t comma_page_has_keys(void);
void comma_app_takes_keys_in(NSWindow *window);

@interface Keys : NSView
@end
@implementation Keys
- (BOOL)acceptsFirstResponder {
  return YES;
}
@end

static int bad;
static void is(int got, int want, const char *what) {
  if (got != want) {
    printf("%s: %d, not %d\n", what, got, want);
    bad = 1;
  }
}

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    NSWindow *w = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 400, 300)
                                              styleMask:NSWindowStyleMaskTitled
                                                backing:NSBackingStoreBuffered
                                                  defer:YES];
    Keys *canvas = [[Keys alloc] initWithFrame:NSMakeRect(0, 0, 200, 300)];
    WKWebView *page = [[WKWebView alloc] initWithFrame:NSMakeRect(200, 0, 200, 300)];
    Keys *inside = [[Keys alloc] initWithFrame:NSMakeRect(0, 0, 10, 10)];
    [w.contentView addSubview:canvas];
    [w.contentView addSubview:page];
    [page addSubview:inside];
    is(comma_page_keys_in(nil), 0, "no window");
    is(comma_page_keys_in(w), 0, "the window itself");
    is([w makeFirstResponder:canvas], 1, "the canvas takes the keyboard");
    is(comma_page_keys_in(w), 0, "the canvas beside a page");
    is([w makeFirstResponder:page], 1, "the page takes the keyboard");
    is(comma_page_keys_in(w), 1, "the page");
    is([w makeFirstResponder:inside], 1, "what the page holds takes the keyboard");
    is(comma_page_keys_in(w), 1, "what the page holds");
    is(comma_page_has_keys(), 0, "no window in use");
    comma_app_takes_keys_in(w);
    is(w.firstResponder == canvas, 1, "taken back, the canvas has the keyboard");
    Keys *field = [[Keys alloc] initWithFrame:NSMakeRect(0, 0, 10, 10)];
    [w.contentView addSubview:field];
    is([w makeFirstResponder:field], 1, "another view of the app's takes the keyboard");
    comma_app_takes_keys_in(w);
    is(w.firstResponder == field, 1, "it is no page: it keeps the keyboard");
  }
  puts(bad ? "FAILED" : "ok");
  return bad;
}
