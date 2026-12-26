/* Linux: cc -std=gnu11 -pthread -ffunction-sections -Wl,--gc-sections resolver_most_test.c -ldl -o <dir>/resolver_most_test
 * macOS: cc -std=gnu11 -Wl,-dead_strip resolver_most_test.c -framework Security -framework CoreFoundation -o ...
 * Lookups the resolver never answers, each given up: at most COMMA_GAI_MOST of them are under way, and one past them does
 * not resolve and is not asked. An address by its number still is one. Once the resolver answers, names resolve again. */
#include <netdb.h>
#include <pthread.h>
#include <sys/socket.h>
static int test_getaddrinfo(const char *host, const char *service, const struct addrinfo *hints, struct addrinfo **res);
#define getaddrinfo test_getaddrinfo
#include "../native/comma_sock.c"
#undef getaddrinfo
#include <assert.h>

static pthread_mutex_t t_mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t t_cv = PTHREAD_COND_INITIALIZER;
static int t_hold = 1, t_asked = 0;

static int test_getaddrinfo(const char *host, const char *service, const struct addrinfo *hints, struct addrinfo **res) {
    if (hints->ai_flags & AI_NUMERICHOST) return getaddrinfo(host, service, hints, res);
    pthread_mutex_lock(&t_mu);
    t_asked++;
    pthread_cond_broadcast(&t_cv);
    while (t_hold) pthread_cond_wait(&t_cv, &t_mu);
    pthread_mutex_unlock(&t_mu);
    return getaddrinfo("127.0.0.1", service, hints, res);
}

int32_t pion_tls_read_ex(void *h, uint8_t *buf, int32_t cap, int32_t ms, char *err, int32_t len) {
    (void)h; (void)buf; (void)cap; (void)ms; (void)err; (void)len;
    abort();
}
int32_t pion_tls_write_ex(void *h, const uint8_t *buf, int32_t n, int32_t ms, char *err, int32_t len) {
    (void)h; (void)buf; (void)n; (void)ms; (void)err; (void)len;
    abort();
}

int main(void) {
    alarm(20);
    char out[256];
    assert(comma_sock_connect_timeout(NULL, 9, 100, 0) == -2 && comma_sock_connect_timeout("", 9, 100, 0) == -2);
    assert(t_asked == 0);
    for (int i = 0; i < COMMA_GAI_MOST + 8; i++) assert(comma_sock_resolve("slow.example.com", 1, out, sizeof out, 0) == -2);
    pthread_mutex_lock(&t_mu);
    while (t_asked < COMMA_GAI_MOST) pthread_cond_wait(&t_cv, &t_mu);
    assert(t_asked == COMMA_GAI_MOST);
    pthread_mutex_unlock(&t_mu);
    assert(__atomic_load_n(&comma_gai_live, __ATOMIC_ACQUIRE) == COMMA_GAI_MOST);
    /* (with all the time there is: refused, not waited for) */
    assert(comma_sock_resolve("slow.example.com", 60000, out, sizeof out, 0) == -2 && t_asked == COMMA_GAI_MOST);
    assert(comma_sock_resolve("127.0.0.1", 60000, out, sizeof out, 0) == 1);

    pthread_mutex_lock(&t_mu);
    t_hold = 0;
    pthread_cond_broadcast(&t_cv);
    pthread_mutex_unlock(&t_mu);
    while (__atomic_load_n(&comma_gai_live, __ATOMIC_ACQUIRE)) usleep(1000);
    assert(comma_sock_resolve("slow.example.com", 60000, out, sizeof out, 0) == 1 && strstr(out, "127.0.0.1"));
    puts("resolver_most_test: ok");
    return 0;
}
