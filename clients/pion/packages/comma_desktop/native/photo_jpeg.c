// A camera's photo (HEIC, HEIF, whatever ImageIO reads) as a JPEG the server takes, for photo_jpeg.pion: macOS's ImageIO,
// which `sips` runs for the Electron client (clients/packages/core/src/hosts/image-transcoder.ts), at the same quality
// and with the photo's own properties (its orientation, its color profile) kept. None elsewhere.

#include <stddef.h>
#include <stdint.h>

#if defined(__APPLE__)
#include <CoreFoundation/CoreFoundation.h>
#include <ImageIO/ImageIO.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

// (the worker's thread drains no pool of its own)
extern void *objc_autoreleasePoolPush(void);
extern void objc_autoreleasePoolPop(void *pool);

// The largest picture decoded at all, by its header (comma_host attachments.pion `IMAGE_DECODE_EDGE_MAX`,
// `IMAGE_DECODE_PIXELS_MAX`): scaling one down decodes all of it first, in this process.
#define PHOTO_DECODE_EDGE_MAX 32768
#define PHOTO_DECODE_PIXELS_MAX 100000000LL

static int64_t photo_number(CFDictionaryRef props, CFStringRef key) {
  int64_t n = 0;
  CFTypeRef v = props ? CFDictionaryGetValue(props, key) : NULL;
  if (v && CFGetTypeID(v) == CFNumberGetTypeID()) CFNumberGetValue((CFNumberRef)v, kCFNumberSInt64Type, &n);
  return n;
}

// Picture `at` of `src` as a JPEG, its longest edge at most `edge` (0: as it is); NULL where ImageIO makes none.
static CFMutableDataRef photo_encode(CGImageSourceRef src, size_t at, int64_t edge) {
  CFMutableDataRef out = CFDataCreateMutable(NULL, 0);
  CGImageDestinationRef to = out ? CGImageDestinationCreateWithData(out, CFSTR("public.jpeg"), 1, NULL) : NULL;
  CFMutableDictionaryRef how =
      CFDictionaryCreateMutable(NULL, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
  bool made = false;
  if (to && how) {
    double quality = 0.9;
    CFNumberRef q = CFNumberCreate(NULL, kCFNumberDoubleType, &quality);
    CFNumberRef e = edge > 0 ? CFNumberCreate(NULL, kCFNumberSInt64Type, &edge) : NULL;
    if (q) CFDictionarySetValue(how, kCGImageDestinationLossyCompressionQuality, q);
    if (e) CFDictionarySetValue(how, kCGImageDestinationImageMaxPixelSize, e);
    if (q && (e || edge <= 0)) {
      CGImageDestinationAddImageFromSource(to, src, at, how);
      made = CGImageDestinationFinalize(to) && CFDataGetLength(out) > 0;
    }
    if (q) CFRelease(q);
    if (e) CFRelease(e);
  }
  if (how) CFRelease(how);
  if (to) CFRelease(to);
  if (!made && out) {
    CFRelease(out);
    out = NULL;
  }
  return out;
}

int32_t comma_photo_jpeg_here(void) { return 1; }

// The first picture of `bytes` as a JPEG of at most `max_bytes`, malloc'ed (comma_browser_free, which is free), its
// length in `out_len`: as large as it is, or, where it is past `max_edge` or `max_pixels` or its JPEG is past `max_bytes`,
// with its longest edge at `fit_edge`. NULL where it cannot be read, does not fit, or is past what is decoded at all.
void *comma_photo_jpeg(const void *bytes, int64_t len, int64_t max_bytes, int64_t max_edge, int64_t max_pixels,
                       int64_t fit_edge, int64_t *out_len) {
  if (!out_len) return NULL;
  *out_len = 0;
  if (!bytes || len <= 0 || max_bytes <= 0 || max_edge <= 0 || max_pixels <= 0 || fit_edge <= 0) return NULL;
  void *pool = objc_autoreleasePoolPush();
  void *said = NULL;
  CFDataRef data = CFDataCreateWithBytesNoCopy(NULL, (const UInt8 *)bytes, (CFIndex)len, kCFAllocatorNull);
  CGImageSourceRef src = data ? CGImageSourceCreateWithData(data, NULL) : NULL;
  if (src && CGImageSourceGetCount(src) > 0) {
    size_t at = CGImageSourceGetPrimaryImageIndex(src);
    CFDictionaryRef props = CGImageSourceCopyPropertiesAtIndex(src, at, NULL);
    int64_t w = photo_number(props, kCGImagePropertyPixelWidth), h = photo_number(props, kCGImagePropertyPixelHeight);
    if (props) CFRelease(props);
    if (w > 0 && h > 0 && w <= PHOTO_DECODE_EDGE_MAX && h <= PHOTO_DECODE_EDGE_MAX &&
        w <= PHOTO_DECODE_PIXELS_MAX / h) {
      bool whole = w <= max_edge && h <= max_edge && w <= max_pixels / h;
      CFMutableDataRef jpeg = whole ? photo_encode(src, at, 0) : NULL;
      if (!whole || (jpeg && CFDataGetLength(jpeg) > max_bytes)) {
        if (jpeg) CFRelease(jpeg);
        jpeg = photo_encode(src, at, fit_edge);
      }
      if (jpeg) {
        CFIndex n = CFDataGetLength(jpeg);
        if (n <= max_bytes && (said = malloc((size_t)n))) {
          memcpy(said, CFDataGetBytePtr(jpeg), (size_t)n);
          *out_len = n;
        }
        CFRelease(jpeg);
      }
    }
  }
  if (src) CFRelease(src);
  if (data) CFRelease(data);
  objc_autoreleasePoolPop(pool);
  return said;
}
#else
int32_t comma_photo_jpeg_here(void) { return 0; }

void *comma_photo_jpeg(const void *bytes, int64_t len, int64_t max_bytes, int64_t max_edge, int64_t max_pixels,
                       int64_t fit_edge, int64_t *out_len) {
  (void)bytes, (void)len, (void)max_bytes, (void)max_edge, (void)max_pixels, (void)fit_edge;
  if (out_len) *out_len = 0;
  return NULL;
}
#endif
