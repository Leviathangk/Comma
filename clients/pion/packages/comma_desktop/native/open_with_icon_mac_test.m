/* Native regression test (macOS): an application's icon (darwin/open_with_icon_mac.m).
 *
 * Finder's is a PNG on the main thread, and none on another. Drawing that throws gives none, and leaves the graphics
 * context that was current and no bitmap behind. No place for the length: none, not a crash.
 *
 *   clang -std=gnu11 -Wall -Wextra -Werror open_with_icon_mac_test.m -framework AppKit -o <dir>/open_with_icon_mac_test
 *   <dir>/open_with_icon_mac_test
 */
#import <AppKit/AppKit.h>
#include <assert.h>
#include <pthread.h>
#include <stdio.h>
#include <unistd.h>

static int throws = 0, bitmaps = 0;

@interface TestImage : NSImage
@end
@implementation TestImage
- (void)drawInRect:(NSRect)to fromRect:(NSRect)from operation:(NSCompositingOperation)op fraction:(CGFloat)f {
  (void)to, (void)from, (void)op, (void)f;
  [NSException raise:@"test" format:@"no drawing"];
}
@end

/* (a bitmap that is counted while it is there) */
@interface TestBitmap : NSBitmapImageRep
@end
@implementation TestBitmap
+ (instancetype)allocWithZone:(struct _NSZone *)zone {
  bitmaps++;
  return [super allocWithZone:zone];
}
- (void)dealloc {
  bitmaps--;
  [super dealloc];
}
@end

@interface NSWorkspace (Test)
- (NSImage *)testIconForFile:(NSString *)path;
@end
@implementation NSWorkspace (Test)
- (NSImage *)testIconForFile:(NSString *)path {
  return throws ? [[[TestImage alloc] initWithSize:NSMakeSize(48, 48)] autorelease] : [self iconForFile:path];
}
@end

#define iconForFile testIconForFile
#define NSBitmapImageRep TestBitmap
#include "darwin/open_with_icon_mac.m"
#undef iconForFile
#undef NSBitmapImageRep

static const char finder[] = "/System/Library/CoreServices/Finder.app";

static void *elsewhere(void *out) {
  int64_t n = -1;
  *(int *)out = comma_open_with_icon(finder, &n) == NULL && n == 0;
  return NULL;
}

int main(void) {
  alarm(30);
  int64_t n = -1;
  unsigned char *png = comma_open_with_icon(finder, &n);
  assert(png && n > 24 && memcmp(png, "\x89PNG", 4) == 0 && png[19] == 48 && png[23] == 48);
  free(png);
  assert(bitmaps == 0);
  assert(comma_open_with_icon(finder, NULL) == NULL && comma_open_with_icon(NULL, &n) == NULL && n == 0);

  int none = 0;
  pthread_t t;
  assert(pthread_create(&t, NULL, elsewhere, &none) == 0 && pthread_join(t, NULL) == 0 && none);

  @autoreleasepool {
    NSBitmapImageRep *mine = [[[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:8 pixelsHigh:8 bitsPerSample:8
        samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0] autorelease];
    NSGraphicsContext *current = [NSGraphicsContext graphicsContextWithBitmapImageRep:mine];
    [NSGraphicsContext setCurrentContext:current];
    throws = 1, n = -1;
    assert(comma_open_with_icon(finder, &n) == NULL && n == 0);
    assert([NSGraphicsContext currentContext] == current);
    assert(bitmaps == 0);
    [NSGraphicsContext setCurrentContext:nil];
  }
  puts("open_with_icon_mac_test: ok");
  return 0;
}
