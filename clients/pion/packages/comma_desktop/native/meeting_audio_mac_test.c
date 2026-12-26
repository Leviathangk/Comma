/* Native regression test (macOS): the encode of a WAV whose header says more than a recording has.
 *
 * A mono and a stereo WAV are encoded. One of more channels than MA_CHANNELS_MOST or of a rate past MA_RATE_MOST is
 * refused as it is opened, whatever AudioToolbox makes of it. The AAC rate of any number, NaN and infinity too, is one AAC
 * has, worked out without a conversion C leaves undefined (built to trap on one).
 *
 *   clang -std=gnu11 -Wall -Wextra -Werror -fsanitize=float-cast-overflow -fsanitize-trap=all meeting_audio_mac_test.c \
 *     -framework AudioToolbox -framework CoreFoundation -o <dir>/meeting_audio_mac_test && <dir>/meeting_audio_mac_test
 */
#define _DARWIN_C_SOURCE
#include <AudioToolbox/AudioToolbox.h>
#include <assert.h>
#include <math.h>
#include <unistd.h>

/* (the header as the test says it, over what the file has: 0 the file's own) */
static UInt32 say_channels = 0;
static double say_rate = 0;
static OSStatus test_property(ExtAudioFileRef f, ExtAudioFilePropertyID id, UInt32 *size, void *out) {
  OSStatus said = ExtAudioFileGetProperty(f, id, size, out);
  if (id == kExtAudioFileProperty_FileDataFormat) {
    AudioStreamBasicDescription *d = (AudioStreamBasicDescription *)out;
    if (say_channels) d->mChannelsPerFrame = say_channels;
    if (say_rate != 0) d->mSampleRate = say_rate;
  }
  return said;
}
static int made = 0; /* (how often a buffer was asked for: a refused header asks for none) */
static void *test_malloc(size_t n) {
  made++;
  return malloc(n);
}
#define ExtAudioFileGetProperty test_property
#define malloc test_malloc
#include "meeting_audio.c"
#undef malloc

static char dir[] = "/tmp/comma_meeting_audio_XXXXXX", wav[64], m4a[64];

static void put(FILE *f, uint32_t v, int bytes) {
  for (int i = 0; i < bytes; i++) fputc((int)(v >> (8 * i) & 0xFF), f);
}

/* a tenth of a second of 16-bit silence */
static void write_wav(uint32_t channels, uint32_t rate) {
  uint32_t data = rate / 10 * channels * 2;
  FILE *f = fopen(wav, "wb");
  assert(f);
  fputs("RIFF", f), put(f, 36 + data, 4), fputs("WAVEfmt ", f), put(f, 16, 4), put(f, 1, 2), put(f, channels, 2);
  put(f, rate, 4), put(f, rate * channels * 2, 4), put(f, channels * 2, 2), put(f, 16, 2), fputs("data", f), put(f, data, 4);
  for (uint32_t i = 0; i < data; i++) fputc(0, f);
  assert(fclose(f) == 0);
}

static void encodes(uint32_t channels, uint32_t rate) {
  write_wav(channels, rate);
  void *h = comma_recording_encode_open(wav, m4a);
  assert(h);
  int32_t said = 1;
  while (said == 1) said = comma_recording_encode_step(h);
  assert(said == 0 && comma_recording_encode_close(h) == 0);
}

static void refused(uint32_t channels, double rate) {
  say_channels = channels, say_rate = rate, made = 0;
  assert(comma_recording_encode_open(wav, m4a) == NULL && made == 0);
  say_channels = 0, say_rate = 0;
}

int main(void) {
  alarm(30);
  assert(mkdtemp(dir));
  snprintf(wav, sizeof wav, "%s/a.wav", dir);
  snprintf(m4a, sizeof m4a, "%s/a.m4a", dir);
  encodes(1, 16000);
  encodes(2, 48000);
  refused(MA_CHANNELS_MOST + 1, 0);
  refused(0x20000, 0); /* (its buffer's size would come round to 0) */
  refused(UINT32_MAX, 0);
  refused(0, MA_RATE_MOST + 1);
  refused(0, INFINITY);
  refused(0, NAN);
  refused(0, -48000);
  assert(ma_rate(16000) == 16000 && ma_rate(9000) == 11025 && ma_rate(88200) == 44100 && ma_rate(96000) == 48000);
  assert(ma_rate(INFINITY) == 48000 && ma_rate(1e300) == 48000 && ma_rate(NAN) == 48000);
  unlink(wav), unlink(m4a), rmdir(dir);
  puts("meeting_audio_mac_test: ok");
  return 0;
}
