/* Native regression test (Linux and macOS): browser_import_native.c's copy of a file a chunk at a time
 * (comma_fs_copy_*). A copy goes through whole; no copy, no buffer, no room or a length below nothing is refused by
 * each call, never read as the file's end nor as written; a pipe is no plain file, and is not waited on.
 *
 *   cc -std=gnu11 -Wall -Wextra -Werror -pthread fs_copy_test.c -ldl -o <dir>/fs_copy_test && <dir>/fs_copy_test
 * On macOS:
 *   cc -std=gnu11 -Wall -Wextra -Werror fs_copy_test.c -framework CoreFoundation -framework CoreGraphics \
 *     -framework CoreServices -framework ImageIO -framework Security -framework AppKit -lobjc \
 *     -o <dir>/fs_copy_test && <dir>/fs_copy_test
 */
#if defined(__APPLE__) && !defined(_DARWIN_C_SOURCE)
#define _DARWIN_C_SOURCE
#endif
#include "browser_import_native.c"
#include <assert.h>

int main(void) {
  alarm(20);
  char dir[] = "/tmp/comma_fs_copy_XXXXXX", src[64], dst[64], pipe[64];
  assert(mkdtemp(dir));
  snprintf(src, sizeof src, "%s/src", dir);
  snprintf(dst, sizeof dst, "%s/dst", dir);
  snprintf(pipe, sizeof pipe, "%s/pipe", dir);
  FILE *f = fopen(src, "wb");
  assert(f && fwrite("plan", 1, 4, f) == 4 && fclose(f) == 0);

  int64_t size = 0;
  int32_t err = 0;
  uint8_t buf[16];
  assert(mkfifo(pipe, 0600) == 0);
  assert(comma_fs_copy_open(pipe, dst, &size, &err) == 0 && err == 1 && size == -1 && access(dst, F_OK) != 0);

  int64_t h = comma_fs_copy_open(src, dst, &size, &err);
  assert(h && err == 0 && size == 4);
  assert(comma_fs_copy_read(0, buf, 16) == -1 && comma_fs_copy_read(h, NULL, 16) == -1);
  assert(comma_fs_copy_read(h, buf, 0) == -1 && comma_fs_copy_read(h, buf, -1) == -1);
  assert(comma_fs_copy_read(h, buf, 16) == 4 && comma_fs_copy_read(h, buf + 4, 12) == 0);
  assert(comma_fs_copy_write(0, buf, 4) == -1 && comma_fs_copy_write(h, NULL, 4) == -1 && comma_fs_copy_write(h, buf, -1) == -1);
  assert(comma_fs_copy_write(h, buf, 4) == 0 && comma_fs_copy_write(h, NULL, 0) == 0);
  assert(comma_fs_copy_same(0, 4) == 0 && comma_fs_copy_same(h, 4) == 1);
  assert(comma_fs_copy_close(0, 1) == -1 && comma_fs_copy_close(h, 1) == 0);
  f = fopen(dst, "rb");
  assert(f && fread(buf, 1, 16, f) == 4 && memcmp(buf, "plan", 4) == 0);
  fclose(f);
  unlink(src), unlink(dst), unlink(pipe), rmdir(dir);
  puts("fs_copy_test: ok");
  return 0;
}
