/* Native regression test (macOS): secret_apple.c's run of a proxy script.
 *
 * A script whose server never answers ends its asker in time though the wall clock stands still (put back, it would hold
 * the asker past its time). The longest host name a proxy may have is written whole, with every one after it; what does
 * not fit the room there is, is told and not counted.
 *
 *   cc -std=gnu11 -Wall -Wextra -Werror secret_apple_test.c -framework CoreFoundation -framework Security \
 *     -framework CFNetwork -o <dir>/secret_apple_test && <dir>/secret_apple_test
 */
#include <CFNetwork/CFNetwork.h>
#include <arpa/inet.h>
#include <assert.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

__attribute__((unused)) static CFAbsoluteTime test_wall(void) { return 0; }
#define CFAbsoluteTimeGetCurrent() test_wall()
#include "../secret_apple.c"

static CFDictionaryRef proxy(CFStringRef type, CFStringRef host, int port) {
  CFNumberRef n = CFNumberCreate(NULL, kCFNumberIntType, &port);
  const void *k[] = {kCFProxyTypeKey, kCFProxyHostNameKey, kCFProxyPortNumberKey}, *v[] = {type, host, n};
  CFDictionaryRef d = CFDictionaryCreate(NULL, k, v, 3, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
  CFRelease(n);
  return d;
}

static void longest_names(void) {
  char name[1024], want[8192];
  memset(name, 'a', sizeof name);
  name[1] = ':'; /* (as an IPv6 address: in brackets) */
  name[1023] = 0;
  CFStringRef host = CFStringCreateWithCString(NULL, name, kCFStringEncodingUTF8);
  const void *all[3];
  int at = 0;
  for (int i = 0; i < 3; i++) {
    all[i] = proxy(kCFProxyTypeSOCKS, host, INT32_MAX);
    at += snprintf(want + at, sizeof want - (size_t)at, "SOCKS5 [%s]:%d;", name, INT32_MAX);
  }
  CFArrayRef list = CFArrayCreate(NULL, all, 3, &kCFTypeArrayCallBacks);
  int64_t n = -1;
  char *said = pac_text(list, &n);
  assert(said && n == at && strcmp(said, want) == 0);
  free(said);
  CFRelease(list);
  for (int i = 0; i < 3; i++) CFRelease(all[i]);
  CFRelease(host);
}

static void room(void) {
  size_t at = 3;
  assert(pac_put(&at, 10, 6) && at == 9);
  assert(!pac_put(&at, 10, 1) && !pac_put(&at, 10, -1) && at == 9);
}

static void silent_server(void) {
  int s = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in a = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
  socklen_t len = sizeof a;
  assert(s >= 0 && bind(s, (struct sockaddr *)&a, len) == 0 && listen(s, 8) == 0 && getsockname(s, (struct sockaddr *)&a, &len) == 0);
  char script[64];
  snprintf(script, sizeof script, "http://127.0.0.1:%d/p.pac", ntohs(a.sin_port));
  int64_t n = 0;
  assert(comma_pac_proxies("https://example.com/", script, 300, &n) == NULL && n == -1);
  close(s);
}

int main(void) {
  alarm(10);
  room();
  longest_names();
  silent_server();
  puts("secret_apple_test: ok");
  return 0;
}
