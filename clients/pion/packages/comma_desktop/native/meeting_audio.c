/* A meeting's recording made the file it is kept as, for meeting_save.pion: its WAV encoded to AAC in an M4A by
 * AudioToolbox (macOS), as the Electron app's helper does it (RecordingEncoder.swift: mono, 48 kbps, the source's rate
 * where AAC has it), and a finished file given its name in a folder without ever replacing one there. An encode and a
 * copy go one bounded step a call, so the caller stops between two whenever it wants. No other system here has an AAC
 * encoder this app may use: `comma_recording_encode_here` is 0 there and the WAV itself is kept. */

#if defined(__linux__) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE
#endif

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#include <io.h>
#include <windows.h>

static wchar_t *ma_wide(const char *s) {
  int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s, -1, NULL, 0);
  wchar_t *w = n > 0 ? (wchar_t *)malloc((size_t)n * sizeof(wchar_t)) : NULL;
  if (w) MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s, -1, w, n);
  return w;
}

/* `to` made another name of the file `from`: 0 made, 1 the name is taken, 2 this volume (or these two) cannot, -1. */
int32_t comma_recording_link(const char *from, const char *to) {
  wchar_t *a = ma_wide(from), *b = ma_wide(to);
  int32_t said = -1;
  if (a && b) {
    if (CreateHardLinkW(b, a, NULL)) {
      said = 0;
    } else {
      DWORD e = GetLastError();
      said = e == ERROR_ALREADY_EXISTS || e == ERROR_FILE_EXISTS ? 1 : e == ERROR_FILE_NOT_FOUND || e == ERROR_PATH_NOT_FOUND ? -1 : 2;
    }
  }
  free(a);
  free(b);
  return said;
}

/* `from` renamed to `to`, which must not be there: 0 done, 1 the name is taken, -1. */
int32_t comma_recording_rename(const char *from, const char *to) {
  wchar_t *a = ma_wide(from), *b = ma_wide(to);
  int32_t said = -1;
  if (a && b) {
    if (MoveFileExW(a, b, MOVEFILE_WRITE_THROUGH)) {
      said = 0;
    } else {
      DWORD e = GetLastError();
      said = e == ERROR_ALREADY_EXISTS || e == ERROR_FILE_EXISTS ? 1 : -1;
    }
  }
  free(a);
  free(b);
  return said;
}

static FILE *ma_open(const char *path, const wchar_t *mode) {
  wchar_t *w = ma_wide(path);
  FILE *f = w ? _wfopen(w, mode) : NULL;
  free(w);
  return f;
}
#define MA_READ L"rb"
#define MA_NEW L"wbx"
static int ma_sync(FILE *f) { return fflush(f) == 0 && _commit(_fileno(f)) == 0 ? 0 : -1; }
#else
#include <errno.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#ifdef __linux__
#include <sys/syscall.h>
#endif

int32_t comma_recording_link(const char *from, const char *to) {
  if (link(from, to) == 0) return 0;
  if (errno == EEXIST) return 1;
  return errno == ENOENT || errno == ENOTDIR ? -1 : 2;
}

int32_t comma_recording_rename(const char *from, const char *to) {
#ifdef __APPLE__
  if (renamex_np(from, to, RENAME_EXCL) == 0) return 0;
  if (errno == EEXIST) return 1;
  if (errno != ENOTSUP && errno != EINVAL) return -1;
#elif defined(__linux__) && defined(SYS_renameat2)
  /* (RENAME_NOREPLACE, by its number: older headers lack its name) */
  if (syscall(SYS_renameat2, AT_FDCWD, from, AT_FDCWD, to, 1u) == 0) return 0;
  if (errno == EEXIST) return 1;
  if (errno != ENOSYS && errno != EINVAL && errno != ENOTSUP) return -1;
#endif
  /* (a system or a volume with neither: looked first) */
  struct stat st;
  if (lstat(to, &st) == 0) return 1;
  return errno == ENOENT && rename(from, to) == 0 ? 0 : -1;
}

static FILE *ma_open(const char *path, const char *mode) { return fopen(path, mode); }
#define MA_READ "rb"
#define MA_NEW "wbx"
static int ma_sync(FILE *f) { return fflush(f) == 0 && fsync(fileno(f)) == 0 ? 0 : -1; }
#endif

#define MA_CHUNK (1 << 20)

typedef struct ma_copy {
  FILE *from;
  FILE *to;
  unsigned char *buf;
} ma_copy;

/* A copy of `from` begun at `to`, which must not be there; NULL where it cannot be. */
void *comma_recording_copy_open(const char *from, const char *to) {
  ma_copy *c = (ma_copy *)calloc(1, sizeof(ma_copy));
  if (!c) return NULL;
  c->buf = (unsigned char *)malloc(MA_CHUNK);
  c->from = c->buf ? ma_open(from, MA_READ) : NULL;
  c->to = c->from ? ma_open(to, MA_NEW) : NULL;
  if (c->to) return c;
  if (c->from) fclose(c->from);
  free(c->buf);
  free(c);
  return NULL;
}

/* One step: 1 more to do, 0 all copied, -1 failed. */
int32_t comma_recording_copy_step(void *h) {
  ma_copy *c = (ma_copy *)h;
  size_t n = fread(c->buf, 1, MA_CHUNK, c->from);
  if (n > 0 && fwrite(c->buf, 1, n, c->to) != n) return -1;
  if (n == MA_CHUNK) return 1;
  return ferror(c->from) ? -1 : 0;
}

/* The copy ended, whole or not: 0 what was written is on the disk. */
int32_t comma_recording_copy_close(void *h) {
  ma_copy *c = (ma_copy *)h;
  int ok = ma_sync(c->to);
  if (fclose(c->to) != 0) ok = -1;
  fclose(c->from);
  free(c->buf);
  free(c);
  return ok;
}

#ifdef __APPLE__
#include <AudioToolbox/AudioToolbox.h>
#include <CoreFoundation/CoreFoundation.h>

#define MA_FRAMES 8192
/* (a WAV's header says any: past these it is no recording of ours, and its numbers fit what is worked out of them) */
#define MA_CHANNELS_MOST 64
#define MA_RATE_MOST 768000.0

typedef struct ma_encode {
  ExtAudioFileRef from;
  ExtAudioFileRef to;
  AudioBufferList list;
  UInt32 bytes;
  void *buf;
} ma_encode;

/* (RecordingEncoder.swift `aacSampleRate`) */
static double ma_rate(double from) {
  static const double rates[] = {8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000};
  if (from > MA_RATE_MOST) return 48000;
  if (from > 48000) return (uint64_t)from % 44100 == 0 ? 44100 : 48000;
  for (size_t i = 0; i < sizeof(rates) / sizeof(rates[0]); i++)
    if (rates[i] >= from) return rates[i];
  return 48000;
}

/* (RecordingEncoder.swift `aacBitRate`: the target where the encoder takes it, else the highest under it, else the
 * lowest over it) */
static UInt32 ma_bit_rate(AudioConverterRef conv) {
  const UInt32 want = 48000;
  UInt32 size = 0;
  if (AudioConverterGetPropertyInfo(conv, kAudioConverterApplicableEncodeBitRates, &size, NULL) != noErr ||
      size < sizeof(AudioValueRange))
    return want;
  AudioValueRange *r = (AudioValueRange *)calloc(1, size);
  if (!r) return want;
  double below = 0, above = 0;
  int fits = 0;
  if (AudioConverterGetProperty(conv, kAudioConverterApplicableEncodeBitRates, &size, r) == noErr) {
    for (size_t i = 0; i < size / sizeof(AudioValueRange); i++) {
      if (r[i].mMaximum <= 0) continue;
      if (r[i].mMinimum <= want && want <= r[i].mMaximum) fits = 1;
      if (r[i].mMaximum <= want && r[i].mMaximum > below) below = r[i].mMaximum;
      if (r[i].mMinimum > want && (above == 0 || r[i].mMinimum < above)) above = r[i].mMinimum;
    }
  }
  free(r);
  return fits ? want : below > 0 ? (UInt32)below : above > 0 && above <= UINT32_MAX ? (UInt32)above : want;
}

static CFURLRef ma_url(const char *path) {
  return CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)path, (CFIndex)strlen(path), false);
}

int32_t comma_recording_encode_here(void) { return 1; }

int32_t comma_recording_encode_close(void *h) {
  ma_encode *e = (ma_encode *)h;
  /* (closing writes the AAC tail and the container's index: whether it did is part of the encode) */
  OSStatus said = e->to ? ExtAudioFileDispose(e->to) : -1;
  if (e->from) ExtAudioFileDispose(e->from);
  free(e->buf);
  free(e);
  return said == noErr ? 0 : -1;
}

/* The encode of the WAV `from` begun at `to` (one there is replaced: it is this recording's own scratch file). */
void *comma_recording_encode_open(const char *from, const char *to) {
  ma_encode *e = (ma_encode *)calloc(1, sizeof(ma_encode));
  if (!e) return NULL;
  CFURLRef a = ma_url(from), b = ma_url(to);
  AudioStreamBasicDescription src = {0}, pcm = {0}, aac = {0};
  UInt32 size = sizeof(src);
  int ok = a && b && ExtAudioFileOpenURL(a, &e->from) == noErr &&
           ExtAudioFileGetProperty(e->from, kExtAudioFileProperty_FileDataFormat, &size, &src) == noErr &&
           src.mSampleRate > 0 && src.mSampleRate <= MA_RATE_MOST && src.mChannelsPerFrame > 0 &&
           src.mChannelsPerFrame <= MA_CHANNELS_MOST;
  if (ok) {
    pcm.mFormatID = kAudioFormatLinearPCM;
    pcm.mFormatFlags = kAudioFormatFlagIsSignedInteger | kAudioFormatFlagsNativeEndian | kAudioFormatFlagIsPacked;
    pcm.mSampleRate = src.mSampleRate;
    pcm.mChannelsPerFrame = src.mChannelsPerFrame;
    pcm.mBitsPerChannel = 16;
    pcm.mFramesPerPacket = 1;
    pcm.mBytesPerFrame = pcm.mBytesPerPacket = 2 * src.mChannelsPerFrame;
    aac.mFormatID = kAudioFormatMPEG4AAC;
    aac.mSampleRate = ma_rate(src.mSampleRate);
    aac.mChannelsPerFrame = 1;
    e->bytes = MA_FRAMES * pcm.mBytesPerFrame;
    e->buf = malloc(e->bytes);
    size = sizeof(aac);
    ok = e->buf && AudioFormatGetProperty(kAudioFormatProperty_FormatInfo, 0, NULL, &size, &aac) == noErr &&
         ExtAudioFileSetProperty(e->from, kExtAudioFileProperty_ClientDataFormat, sizeof(pcm), &pcm) == noErr &&
         ExtAudioFileCreateWithURL(b, kAudioFileM4AType, &aac, NULL, kAudioFileFlags_EraseFile, &e->to) == noErr &&
         ExtAudioFileSetProperty(e->to, kExtAudioFileProperty_ClientDataFormat, sizeof(pcm), &pcm) == noErr;
  }
  if (ok) {
    AudioConverterRef conv = NULL;
    size = sizeof(conv);
    ok = ExtAudioFileGetProperty(e->to, kExtAudioFileProperty_AudioConverter, &size, &conv) == noErr && conv;
    UInt32 rate = ok ? ma_bit_rate(conv) : 0;
    CFArrayRef config = NULL;
    ok = ok && AudioConverterSetProperty(conv, kAudioConverterEncodeBitRate, sizeof(rate), &rate) == noErr &&
         ExtAudioFileSetProperty(e->to, kExtAudioFileProperty_ConverterConfig, sizeof(config), &config) == noErr;
  }
  if (a) CFRelease(a);
  if (b) CFRelease(b);
  if (ok) {
    e->list.mNumberBuffers = 1;
    e->list.mBuffers[0].mNumberChannels = pcm.mChannelsPerFrame;
    return e;
  }
  comma_recording_encode_close(e);
  return NULL;
}

/* One step: 1 more to do, 0 all written, -1 failed. */
int32_t comma_recording_encode_step(void *h) {
  ma_encode *e = (ma_encode *)h;
  UInt32 n = MA_FRAMES;
  e->list.mBuffers[0].mData = e->buf;
  e->list.mBuffers[0].mDataByteSize = e->bytes;
  if (ExtAudioFileRead(e->from, &n, &e->list) != noErr) return -1;
  if (n == 0) return 0;
  return ExtAudioFileWrite(e->to, n, &e->list) == noErr ? 1 : -1;
}
#else
int32_t comma_recording_encode_here(void) { return 0; }
void *comma_recording_encode_open(const char *from, const char *to) { (void)from; (void)to; return NULL; }
int32_t comma_recording_encode_step(void *h) { (void)h; return -1; }
int32_t comma_recording_encode_close(void *h) { (void)h; return -1; }
#endif
