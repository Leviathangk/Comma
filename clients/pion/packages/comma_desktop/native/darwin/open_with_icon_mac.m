/* An application's own icon for the Open in list (open_with.pion; the Electron client's FileApplications addon,
 * native/macos/FileApplications/src/file_applications.mm `ApplicationIcon`): what Finder shows for the bundle at `app`,
 * as a PNG. A menu draws it 24 points wide, so it is 48 pixels a side: an icon of fewer is stretched on a display of two
 * pixels to the point. One past 12000 bytes is left out, as there. Asked on the main thread alone: none on another. */
#import <AppKit/AppKit.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

enum { kIconPixels = 48, kIconMostBytes = 12000 };

void *comma_open_with_icon(const char *app, int64_t *out_len) {
  if (!out_len) return NULL;
  *out_len = 0;
  if (!app || app[0] != '/' || ![NSThread isMainThread]) return NULL;
  void *out = NULL;
  @autoreleasepool {
    NSBitmapImageRep *bitmap = nil;
    @try {
      NSString *path = [NSString stringWithUTF8String:app];
      if (!path || ![[NSFileManager defaultManager] fileExistsAtPath:path]) return NULL;
      NSImage *image = [[NSWorkspace sharedWorkspace] iconForFile:path];
      bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL
                                                       pixelsWide:kIconPixels
                                                       pixelsHigh:kIconPixels
                                                    bitsPerSample:8
                                                  samplesPerPixel:4
                                                         hasAlpha:YES
                                                         isPlanar:NO
                                                   colorSpaceName:NSDeviceRGBColorSpace
                                                      bytesPerRow:0
                                                     bitsPerPixel:0];
      NSGraphicsContext *context = bitmap ? [NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap] : nil;
      if (image && context) {
        [NSGraphicsContext saveGraphicsState];
        @try {
          [NSGraphicsContext setCurrentContext:context];
          context.imageInterpolation = NSImageInterpolationHigh;
          [image drawInRect:NSMakeRect(0, 0, kIconPixels, kIconPixels)
                   fromRect:NSZeroRect
                  operation:NSCompositingOperationCopy
                   fraction:1.0];
        } @finally {
          [NSGraphicsContext restoreGraphicsState];
        }
        NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        if (png.length > 0 && png.length <= kIconMostBytes && (out = malloc(png.length))) {
          memcpy(out, png.bytes, png.length);
          *out_len = (int64_t)png.length;
        }
      }
    } @catch (NSException *e) {
      (void)e;
    } @finally {
#if !__has_feature(objc_arc)
      [bitmap release];
#endif
    }
  }
  return out;
}
