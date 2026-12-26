/* Native regression test: secret_win.c against a stand-in for Windows (run on any system).
 *
 * A proxy script's run that ends, is refused, or is given up leaves no event behind, whether WinHTTP answers it or not;
 * an answer that comes after its asker went ends no other run. A sealed file DPAPI cannot open for want of memory or of
 * its key service may open later (-2); one whose bytes do not open never will (-3). No two writes share a temp file.
 *
 *   cc -std=gnu11 -Wall -Wextra -Werror -pthread secret_win_test.c -o <dir>/secret_win_test && <dir>/secret_win_test
 */
#pragma GCC diagnostic ignored "-Wunused-parameter"
#include <assert.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <wchar.h>

#define WINAPI
#define CALLBACK
#define VOID void
#define TRUE 1
#define FALSE 0
#define CP_UTF8 65001
#define MB_ERR_INVALID_CHARS 8
#define MAX_PATH 260
typedef int BOOL;
typedef int32_t LONG;
typedef uint32_t DWORD, ULONG;
typedef uint64_t ULONGLONG;
typedef uintptr_t DWORD_PTR;
typedef unsigned char BYTE;
typedef void *PVOID, *LPVOID, *HINTERNET, *HMODULE;
typedef const wchar_t *LPCWSTR, *PCWSTR;
typedef wchar_t *LPWSTR;
typedef struct { DWORD cbData; BYTE *pbData; } DATA_BLOB;
typedef struct { int64_t QuadPart; } LARGE_INTEGER;

/* What a HANDLE is here: an event, or a file open. `live` counts those not closed. */
typedef struct { int set; } *HANDLE;
#define INVALID_HANDLE_VALUE ((HANDLE)-1)
static pthread_mutex_t t_mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t t_cv = PTHREAD_COND_INITIALIZER;
static int live;
static HANDLE t_handle(void) {
  HANDLE h = calloc(1, sizeof *h);
  assert(h);
  return live++, h;
}
static BOOL CloseHandle(HANDLE h) { return live--, free(h), TRUE; }

/* (the DWORD codes, as winerror.h has them) */
#define ERROR_SUCCESS 0u
#define ERROR_FILE_NOT_FOUND 2u
#define ERROR_PATH_NOT_FOUND 3u
#define ERROR_NOT_ENOUGH_MEMORY 8u
#define ERROR_INVALID_DATA 13u
#define ERROR_OUTOFMEMORY 14u
#define ERROR_MAX_THRDS_REACHED 164u
#define ERROR_IO_PENDING 997u
#define ERROR_SERVICE_NOT_ACTIVE 1062u
#define ERROR_SHUTDOWN_IN_PROGRESS 1115u
#define ERROR_NOT_ENOUGH_SERVER_MEMORY 1130u
#define ERROR_NO_SYSTEM_RESOURCES 1450u
#define ERROR_COMMITMENT_LIMIT 1455u
#define ERROR_TIMEOUT 1460u
#define RPC_S_NOT_LISTENING 1715u
#define RPC_S_UNKNOWN_IF 1717u
#define RPC_S_NO_ENDPOINT_FOUND 1708u
#define RPC_S_OUT_OF_RESOURCES 1721u
#define RPC_S_SERVER_UNAVAILABLE 1722u
#define RPC_S_SERVER_TOO_BUSY 1723u
#define RPC_S_CALL_FAILED 1726u
#define RPC_S_CALL_FAILED_DNE 1727u
#define EPT_S_CANT_PERFORM_OP 1752u
#define EPT_S_NOT_REGISTERED 1753u
#define ERROR_NOT_ENOUGH_QUOTA 1816u
#define RPC_S_CALL_CANCELLED 1818u
#define RPC_S_COMM_FAILURE 1820u
#define NTE_BAD_KEY_STATE 0x8009000Bu
#define ERROR_WINHTTP_INTERNAL_ERROR 12004u
#define ERROR_WINHTTP_LOGIN_FAILURE 12015u
#define ERROR_WINHTTP_UNABLE_TO_DOWNLOAD_SCRIPT 12167u
#define ERROR_WINHTTP_AUTODETECTION_FAILED 12180u
static DWORD last_error;
static DWORD GetLastError(void) { return last_error; }

/* Text (ASCII alone), the clock, the lock, the events. */
static int MultiByteToWideChar(int cp, DWORD f, const char *s, int n, wchar_t *w, int cap) {
  int len = (int)strlen(s) + 1;
  for (int i = 0; w && i < len; i++) w[i] = (wchar_t)s[i];
  return len;
}
static int WideCharToMultiByte(int cp, DWORD f, const wchar_t *w, int n, char *s, int cap, void *a, void *b) {
  int len = (int)wcslen(w) + 1;
  for (int i = 0; s && i < len; i++) s[i] = (char)w[i];
  return len;
}
static ULONGLONG GetTickCount64(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (ULONGLONG)t.tv_sec * 1000 + (ULONGLONG)t.tv_nsec / 1000000;
}
#define InterlockedIncrement(p) __sync_add_and_fetch((p), 1)
typedef pthread_mutex_t SRWLOCK;
#define SRWLOCK_INIT PTHREAD_MUTEX_INITIALIZER
#define AcquireSRWLockExclusive pthread_mutex_lock
#define ReleaseSRWLockExclusive pthread_mutex_unlock
static HANDLE CreateEventW(void *a, BOOL manual, BOOL set, LPCWSTR name) { return t_handle(); }
static BOOL SetEvent(HANDLE h) {
  pthread_mutex_lock(&t_mu);
  h->set = 1;
  pthread_cond_broadcast(&t_cv);
  return pthread_mutex_unlock(&t_mu), TRUE;
}
#define WAIT_OBJECT_0 0u
#define WAIT_TIMEOUT 258u
static DWORD WaitForSingleObject(HANDLE h, DWORD ms) {
  struct timespec t;
  clock_gettime(CLOCK_REALTIME, &t);
  t.tv_sec += ms / 1000, t.tv_nsec += (long)(ms % 1000) * 1000000;
  if (t.tv_nsec >= 1000000000) t.tv_sec++, t.tv_nsec -= 1000000000;
  pthread_mutex_lock(&t_mu);
  while (!h->set && pthread_cond_timedwait(&t_cv, &t_mu, &t) == 0) {}
  DWORD said = h->set ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
  return pthread_mutex_unlock(&t_mu), said;
}

/* Files: one read holds four bytes; the name each written one was made under is kept. */
#define GENERIC_READ 1
#define GENERIC_WRITE 2
#define FILE_SHARE_READ 0
#define OPEN_EXISTING 0
#define CREATE_ALWAYS 0
#define FILE_ATTRIBUTE_NORMAL 0
#define INVALID_FILE_ATTRIBUTES 0xFFFFFFFFu
#define MOVEFILE_REPLACE_EXISTING 0
#define MOVEFILE_WRITE_THROUGH 0
static wchar_t made[2][64];
static int makes;
static HANDLE CreateFileW(LPCWSTR p, DWORD how, DWORD share, void *sa, DWORD make, DWORD fl, HANDLE t) {
  if (how == GENERIC_WRITE) wcscpy(made[makes++ % 2], p);
  return t_handle();
}
static BOOL GetFileSizeEx(HANDLE h, LARGE_INTEGER *n) { return n->QuadPart = 4, TRUE; }
static BOOL ReadFile(HANDLE h, void *b, DWORD n, DWORD *got, void *o) { return memset(b, 1, n), *got = n, TRUE; }
static BOOL WriteFile(HANDLE h, const void *b, DWORD n, DWORD *put, void *o) { return *put = n, TRUE; }
static BOOL FlushFileBuffers(HANDLE h) { return TRUE; }
static BOOL MoveFileExW(LPCWSTR a, LPCWSTR b, DWORD how) { return TRUE; }
static BOOL DeleteFileW(LPCWSTR p) { return TRUE; }
static DWORD GetFileAttributesW(LPCWSTR p) { return 0; }
static DWORD GetCurrentProcessId(void) { return 7; }
static DWORD GetModuleFileNameW(HMODULE m, wchar_t *w, DWORD cap) { return 0; }

/* DPAPI: it opens nothing, for the reason `unseal`. */
#define CRYPTPROTECT_UI_FORBIDDEN 1
#define BCRYPT_USE_SYSTEM_PREFERRED_RNG 2
static DWORD unseal;
static BOOL CryptProtectData(DATA_BLOB *in, LPCWSTR d, DATA_BLOB *e, void *r, void *p, DWORD f, DATA_BLOB *out) {
  out->pbData = malloc(in->cbData);
  memcpy(out->pbData, in->pbData, out->cbData = in->cbData);
  return TRUE;
}
static BOOL CryptUnprotectData(DATA_BLOB *in, LPWSTR *d, DATA_BLOB *e, void *r, void *p, DWORD f, DATA_BLOB *out) {
  return last_error = unseal, FALSE;
}
static void SecureZeroMemory(void *p, size_t n) { memset(p, 0, n); }
static void LocalFree(void *p) { free(p); }
static void GlobalFree(void *p) { free(p); }
static int BCryptGenRandom(void *a, unsigned char *b, ULONG n, ULONG f) { return -1; }

/* WinHTTP: `script` is how the next run is answered; its context is kept. */
typedef void (*WINHTTP_STATUS_CALLBACK)(HINTERNET, DWORD_PTR, DWORD, LPVOID, DWORD);
typedef struct { BOOL fAutoDetect; LPWSTR lpszAutoConfigUrl, lpszProxy, lpszProxyBypass; } WINHTTP_CURRENT_USER_IE_PROXY_CONFIG;
typedef struct { DWORD dwFlags, dwAutoDetectFlags; LPCWSTR lpszAutoConfigUrl; BOOL fAutoLogonIfChallenged; } WINHTTP_AUTOPROXY_OPTIONS;
typedef struct { BOOL fProxy, fBypass; int ProxyScheme; LPWSTR pwszProxy; uint16_t ProxyPort; } WINHTTP_PROXY_RESULT_ENTRY;
typedef struct { DWORD cEntries; WINHTTP_PROXY_RESULT_ENTRY *pEntries; } WINHTTP_PROXY_RESULT;
typedef struct { DWORD_PTR dwResult; DWORD dwError; } WINHTTP_ASYNC_RESULT;
#define INTERNET_SCHEME_HTTPS 2
#define INTERNET_SCHEME_SOCKS 4
#define WINHTTP_ACCESS_TYPE_NO_PROXY 1
#define WINHTTP_NO_PROXY_NAME NULL
#define WINHTTP_NO_PROXY_BYPASS NULL
#define WINHTTP_FLAG_ASYNC 0
#define WINHTTP_CALLBACK_FLAG_GETPROXYFORURL_COMPLETE 1
#define WINHTTP_CALLBACK_FLAG_REQUEST_ERROR 2
#define WINHTTP_CALLBACK_STATUS_GETPROXYFORURL_COMPLETE 1
#define WINHTTP_CALLBACK_STATUS_REQUEST_ERROR 2
#define WINHTTP_INVALID_STATUS_CALLBACK ((WINHTTP_STATUS_CALLBACK)-1)
#define WINHTTP_AUTOPROXY_CONFIG_URL 1
#define WINHTTP_AUTOPROXY_AUTO_DETECT 2
#define WINHTTP_AUTO_DETECT_TYPE_DHCP 1
#define WINHTTP_AUTO_DETECT_TYPE_DNS_A 2
#define LOAD_LIBRARY_SEARCH_SYSTEM32 0
enum { ANSWERED, NEVER, REFUSED, ONLY_LATE, NO_SCRIPT, LOGIN };
static int script, tries;
static DWORD_PTR context;
static WINHTTP_STATUS_CALLBACK told;
static void answer(DWORD_PTR to, DWORD error) {
  WINHTTP_ASYNC_RESULT r = {0, error};
  told(NULL, to, error ? WINHTTP_CALLBACK_STATUS_REQUEST_ERROR : WINHTTP_CALLBACK_STATUS_GETPROXYFORURL_COMPLETE, &r, sizeof r);
}
static BOOL t_ie(WINHTTP_CURRENT_USER_IE_PROXY_CONFIG *c) { return FALSE; }
static HINTERNET t_open(LPCWSTR a, DWORD b, LPCWSTR c, LPCWSTR d, DWORD e) { return &tries; }
static WINHTTP_STATUS_CALLBACK t_callback(HINTERNET h, WINHTTP_STATUS_CALLBACK cb, DWORD f, DWORD_PTR r) { return told = cb, NULL; }
static DWORD t_resolver(HINTERNET s, HINTERNET *r) { return *r = &tries, ERROR_SUCCESS; }
static DWORD t_for_url(HINTERNET r, PCWSTR url, WINHTTP_AUTOPROXY_OPTIONS *o, DWORD_PTR to) {
  DWORD_PTR before = context;
  context = to, tries++;
  if (script == REFUSED) return ERROR_WINHTTP_INTERNAL_ERROR;
  if (script == ANSWERED) answer(to, ERROR_SUCCESS);
  if (script == ONLY_LATE) answer(before, ERROR_SUCCESS);
  if (script == NO_SCRIPT) answer(to, ERROR_WINHTTP_UNABLE_TO_DOWNLOAD_SCRIPT);
  if (script == LOGIN) answer(to, o->fAutoLogonIfChallenged ? ERROR_SUCCESS : ERROR_WINHTTP_LOGIN_FAILURE);
  return ERROR_IO_PENDING;
}
static DWORD t_result(HINTERNET r, WINHTTP_PROXY_RESULT *out) {
  static WINHTTP_PROXY_RESULT_ENTRY e[] = {{TRUE, FALSE, 1, L"proxy.example.com", 8080}, {FALSE, FALSE, 0, NULL, 0}};
  return out->cEntries = 2, out->pEntries = e, ERROR_SUCCESS;
}
static void t_free_result(WINHTTP_PROXY_RESULT *r) {}
static BOOL t_close(HINTERNET h) { return TRUE; }
static HMODULE LoadLibraryExW(LPCWSTR name, void *r, DWORD f) { return &tries; }
static void *GetProcAddress(HMODULE m, const char *name) {
  static const struct { const char *name; void *fn; } all[] = {
      {"WinHttpGetIEProxyConfigForCurrentUser", t_ie}, {"WinHttpOpen", t_open}, {"WinHttpSetStatusCallback", t_callback},
      {"WinHttpCreateProxyResolver", t_resolver}, {"WinHttpGetProxyForUrlEx", t_for_url}, {"WinHttpGetProxyResult", t_result},
      {"WinHttpFreeProxyResult", t_free_result}, {"WinHttpCloseHandle", t_close}};
  for (size_t i = 0; i < sizeof all / sizeof *all; i++)
    if (strcmp(all[i].name, name) == 0) return all[i].fn;
  return NULL;
}
typedef int INIT_ONCE, *PINIT_ONCE;
#define INIT_ONCE_STATIC_INIT 0
static BOOL InitOnceExecuteOnce(PINIT_ONCE once, BOOL (*run)(PINIT_ONCE, PVOID, PVOID *), PVOID arg, PVOID *out) {
  return *once ? TRUE : (*once = 1, run(once, arg, out));
}

#define SECRET_WIN_TEST
#include "../secret_win.c"

static void pac(int how, int ms, const char *want, int64_t want_len, int want_tries) {
  int64_t n = 0;
  script = how, tries = 0;
  char *said = comma_pac_proxies("https://example.com/", "http://wpad.example.com/p.pac", ms, &n);
  assert(want ? said && strcmp(said, want) == 0 && n == (int64_t)strlen(want) : !said && n == want_len);
  assert(tries == want_tries);
  free(said);
  assert(live == 0 && comma_pac_runs == NULL);
}

static void opens(DWORD why, int64_t want) {
  int64_t n = 0;
  unseal = why;
  assert(comma_secret_file_read("a.secret", &n) == NULL && n == want && live == 0);
}

int main(void) {
  alarm(20);
  const char *text = "PROXY proxy.example.com:8080;DIRECT;";
  pac(ANSWERED, 10000, text, 0, 1);
  pac(REFUSED, 10000, NULL, -1, 1);
  pac(LOGIN, 10000, text, 0, 2);
  pac(NEVER, 20, NULL, -1, 1);
  answer(context, ERROR_SUCCESS); /* (its asker gone) */
  /* (that one answered again while the next is asked: no answer of the next's) */
  pac(ONLY_LATE, 20, NULL, -1, 1);
  pac(NO_SCRIPT, 10000, NULL, -2, 1);
  pac(ANSWERED, 10000, text, 0, 1);

  const DWORD later[] = {8, 14, 164, 1062, 1115, 1130, 1450, 1455, 1460, 1708, 1715, 1717, 1721, 1722, 1723, 1726, 1727, 1752, 1753, 1816, 1818, 1820};
  for (size_t i = 0; i < sizeof later / sizeof *later; i++) opens(later[i], -2);
  opens(ERROR_INVALID_DATA, -3);
  opens(NTE_BAD_KEY_STATE, -3);

  assert(comma_secret_file_write("a.secret", "x") == 0 && comma_secret_file_write("a.secret", "y") == 0);
  assert(makes == 2 && wcscmp(made[0], made[1]) != 0 && live == 0);
  puts("secret_win_test: ok");
  return 0;
}
