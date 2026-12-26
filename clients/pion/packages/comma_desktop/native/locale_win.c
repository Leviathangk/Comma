/* Windows native OS bridges (os.pion):
 * - Location consent status (CapabilityAccessManager ConsentStore registry) & coordinate read (COM ILocation)
 * - Calendar permission status (not gated by OS on Windows: returns 0 Unsupported)
 * - The local network receiver's listener (comma_os_listen_any)
 * - The process's open handles (comma_os_open_handles) */
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <objbase.h>

typedef LONG (WINAPI *CommaBCryptGenRandomFn)(void *, PUCHAR, ULONG, ULONG);

int comma_os_random_bytes(unsigned char *buf, int len) {
  if (!buf || len <= 0) return 0;
  HMODULE mod = LoadLibraryA("bcrypt.dll");
  if (!mod) return 0;
  CommaBCryptGenRandomFn fn = (CommaBCryptGenRandomFn)GetProcAddress(mod, "BCryptGenRandom");
  int ok = 0;
  if (fn) {
    /* BCRYPT_USE_SYSTEM_PREFERRED_RNG = 0x00000002 */
    ok = (fn(NULL, buf, (ULONG)len, 2UL) == 0) ? 1 : 0;
  }
  FreeLibrary(mod);
  return ok;
}

static int comma_win_consent_read(HKEY root, const wchar_t *subkey) {
  HKEY hk = NULL;
  if (RegOpenKeyExW(root, subkey, 0, KEY_READ, &hk) != ERROR_SUCCESS) return 0;
  wchar_t val[32];
  DWORD cb = sizeof(val);
  DWORD type = 0;
  int res = 0;
  if (RegQueryValueExW(hk, L"Value", NULL, &type, (LPBYTE)val, &cb) == ERROR_SUCCESS && type == REG_SZ) {
    if (_wcsicmp(val, L"Allow") == 0) res = 4;
    else if (_wcsicmp(val, L"Deny") == 0) res = 2;
  }
  RegCloseKey(hk);
  return res;
}

int comma_os_location_status(void) {
  const wchar_t *k_user = L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\location";
  const wchar_t *k_nonpkg = L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\location\\NonPackaged";
  int machine = comma_win_consent_read(HKEY_LOCAL_MACHINE, k_user);
  int user = comma_win_consent_read(HKEY_CURRENT_USER, k_user);
  if (machine == 2 || user == 2) return 2;
  int desktop = comma_win_consent_read(HKEY_CURRENT_USER, k_nonpkg);
  if (desktop != 0) return desktop;
  return user == 4 || machine == 4 ? 4 : 1; /* Granted or NotDetermined */
}

int comma_os_location_request(void) {
  return comma_os_location_status() == 4 ? 1 : 0;
}

/* Minimal COM vtables for Windows Location API (locationapi.h) so we need no extra SDK headers. */
typedef struct CommaILatLongReportVtbl {
  HRESULT (STDMETHODCALLTYPE *QueryInterface)(void *This, REFIID riid, void **ppv);
  ULONG (STDMETHODCALLTYPE *AddRef)(void *This);
  ULONG (STDMETHODCALLTYPE *Release)(void *This);
  HRESULT (STDMETHODCALLTYPE *GetSensorID)(void *This, GUID *pSensorID);
  HRESULT (STDMETHODCALLTYPE *GetTimestamp)(void *This, SYSTEMTIME *pCreationTime);
  HRESULT (STDMETHODCALLTYPE *GetValue)(void *This, const void *pKey, void *pValue);
  HRESULT (STDMETHODCALLTYPE *GetLatitude)(void *This, DOUBLE *pLatitude);
  HRESULT (STDMETHODCALLTYPE *GetLongitude)(void *This, DOUBLE *pLongitude);
  HRESULT (STDMETHODCALLTYPE *GetErrorRadius)(void *This, DOUBLE *pErrorRadius);
} CommaILatLongReportVtbl;

typedef struct { CommaILatLongReportVtbl *lpVtbl; } CommaILatLongReport;

typedef struct CommaILocationVtbl {
  HRESULT (STDMETHODCALLTYPE *QueryInterface)(void *This, REFIID riid, void **ppv);
  ULONG (STDMETHODCALLTYPE *AddRef)(void *This);
  ULONG (STDMETHODCALLTYPE *Release)(void *This);
  HRESULT (STDMETHODCALLTYPE *RegisterForReport)(void *This, void *pEvents, REFIID reportType, DWORD dwRequestedReportInterval);
  HRESULT (STDMETHODCALLTYPE *UnregisterForReport)(void *This, REFIID reportType);
  HRESULT (STDMETHODCALLTYPE *GetReport)(void *This, REFIID reportType, void **ppLocationReport);
  HRESULT (STDMETHODCALLTYPE *GetReportStatus)(void *This, REFIID reportType, DWORD *pStatus);
  HRESULT (STDMETHODCALLTYPE *GetReportInterval)(void *This, REFIID reportType, DWORD *pMilliseconds);
  HRESULT (STDMETHODCALLTYPE *SetReportInterval)(void *This, REFIID reportType, DWORD millisecondsRequested);
  HRESULT (STDMETHODCALLTYPE *GetDesiredAccuracy)(void *This, REFIID reportType, DWORD *pDesiredAccuracy);
  HRESULT (STDMETHODCALLTYPE *SetDesiredAccuracy)(void *This, REFIID reportType, DWORD desiredAccuracy);
  HRESULT (STDMETHODCALLTYPE *RequestPermissions)(void *This, HWND hParent, IID pReportTypes[], ULONG count, BOOL fModal);
} CommaILocationVtbl;

typedef struct { CommaILocationVtbl *lpVtbl; } CommaILocation;

int comma_os_location_read(double *lat, double *lon, double *acc, long long *ts_ms, int timeout_ms, int prompt) {
  (void)timeout_ms;
  if (!lat || !lon || !acc || !ts_ms) return 0;
  int status = comma_os_location_status();
  if (status == 2) return -1;
  if (!prompt && status != 4) return 0;

  static const GUID clsid_loc = {0xE5B8E079, 0xEE6D, 0x4E33, {0xA4, 0x38, 0xC8, 0x7F, 0x2E, 0x95, 0x92, 0x54}};
  static const GUID iid_loc   = {0xAB2ECE69, 0x56D9, 0x4F28, {0xB5, 0x25, 0xDE, 0x1B, 0x0E, 0xE4, 0x42, 0x37}};
  static const GUID iid_ll    = {0x7FED806D, 0x0EF8, 0x4F07, {0x80, 0xAC, 0x36, 0xA0, 0xBE, 0xAE, 0x31, 0x34}};

  HRESULT hr_init = CoInitializeEx(NULL, COINIT_MULTITHREADED);
  int did_init = SUCCEEDED(hr_init);
  CommaILocation *loc = NULL;
  int result = 0;
  if (SUCCEEDED(CoCreateInstance(&clsid_loc, NULL, CLSCTX_INPROC_SERVER, &iid_loc, (void **)&loc)) && loc) {
    IID req_types[1] = { iid_ll };
    HRESULT permission = prompt ? loc->lpVtbl->RequestPermissions(loc, NULL, req_types, 1, FALSE) : S_OK;
    void *raw_rep = NULL;
    HRESULT hr = permission == E_ACCESSDENIED ? permission : loc->lpVtbl->GetReport(loc, &iid_ll, &raw_rep);
    if (hr == E_ACCESSDENIED) {
      result = -1;
    } else if (SUCCEEDED(hr) && raw_rep) {
      CommaILatLongReport *ll = NULL;
      CommaILatLongReport *base = (CommaILatLongReport *)raw_rep;
      if (SUCCEEDED(base->lpVtbl->QueryInterface(base, &iid_ll, (void **)&ll)) && ll) {
        double vlat = 0.0, vlon = 0.0, vacc = -1.0;
        if (SUCCEEDED(ll->lpVtbl->GetLatitude(ll, &vlat)) && SUCCEEDED(ll->lpVtbl->GetLongitude(ll, &vlon))) {
          ll->lpVtbl->GetErrorRadius(ll, &vacc);
          SYSTEMTIME st;
          FILETIME ft;
          long long sample_ms = 0;
          if (SUCCEEDED(ll->lpVtbl->GetTimestamp(ll, &st)) && SystemTimeToFileTime(&st, &ft)) {
            ULARGE_INTEGER uli;
            uli.LowPart = ft.dwLowDateTime;
            uli.HighPart = ft.dwHighDateTime;
            /* Windows FILETIME epoch (1601) -> Unix epoch (1970) in 100ns ticks: 116444736000000000ULL */
            if (uli.QuadPart >= 116444736000000000ULL) {
              sample_ms = (long long)((uli.QuadPart - 116444736000000000ULL) / 10000ULL);
            }
          }
          *lat = vlat;
          *lon = vlon;
          *acc = vacc;
          *ts_ms = sample_ms;
          result = 1;
        }
        ll->lpVtbl->Release(ll);
      }
      base->lpVtbl->Release(base);
    }
    loc->lpVtbl->Release(loc);
  }
  if (did_init) CoUninitialize();
  return result;
}

int comma_os_calendar_status(void) { return 0; }
int comma_os_calendar_request(void) { return 0; }
int comma_os_sleep_guard_status(void) { return 0; }
int comma_os_sleep_guard_register(void) { return 0; }
int comma_os_sleep_guard_open_login_items(void) { return 0; }
int comma_os_sleep_guard_set(int disable) { return disable ? 0 : 1; }
int comma_os_notch_send_bridge(const char *prog, const char *json_line) {
  (void)prog;
  (void)json_line;
  return 0;
}
int comma_os_notch_stop(void) { return 1; }

#ifndef WSA_FLAG_NO_HANDLE_INHERIT
#define WSA_FLAG_NO_HANDLE_INHERIT 0x80
#endif

/* The local network receiver's listener, as locale_linux.c's: every interface, IPv6 and IPv4 on one socket, a free port
 * no other program may share, non-blocking, never inherited by a helper; -1 where IPv6 is off, and the caller listens on
 * IPv4 alone. The descriptor is the socket as Pion's runtime keeps one (its low 32 bits); `tcp_close` closes it. */
int comma_os_listen_any(int *port_out) {
  /* Counted by Winsock and never given back: the sockets of the process need it to its end. */
  WSADATA wsa;
  if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return -1;
  SOCKET s = WSASocketW(AF_INET6, SOCK_STREAM, IPPROTO_TCP, NULL, 0, WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT);
  if (s == INVALID_SOCKET) return -1;
  DWORD off = 0;
  BOOL one = TRUE;
  u_long nonblocking = 1;
  struct sockaddr_in6 a;
  int len = (int)sizeof(a);
  memset(&a, 0, sizeof(a));
  a.sin6_family = AF_INET6; /* (the rest is zero: any address, a free port) */
  if (setsockopt(s, IPPROTO_IPV6, IPV6_V6ONLY, (const char *)&off, (int)sizeof(off)) != 0 ||
      setsockopt(s, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, (const char *)&one, (int)sizeof(one)) != 0 ||
      bind(s, (const struct sockaddr *)&a, (int)sizeof(a)) != 0 || listen(s, 16) != 0 ||
      getsockname(s, (struct sockaddr *)&a, &len) != 0 || ioctlsocket(s, FIONBIO, &nonblocking) != 0) {
    closesocket(s);
    return -1;
  }
  if (port_out) *port_out = (int)ntohs(a.sin6_port);
  return (int)s;
}

/* The handles this process has open, its sockets among them (os.pion `os_open_handles`). */
int comma_os_open_handles(void) {
  DWORD n = 0;
  return GetProcessHandleCount(GetCurrentProcess(), &n) ? (int)n : 0;
}

int comma_os_bonjour_start(const char *name, const char *regtype, int port, const char *lan_id, const char *airdrop) {
  (void)name;
  (void)regtype;
  (void)port;
  (void)lan_id;
  (void)airdrop;
  return 0;
}

int comma_os_bonjour_stop(void) { return 1; }
