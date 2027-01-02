// QWS Monitor: shows the monitor of Qwen Workspace on a Nintendo Switch on the same network.
// It finds QWS by itself and is allowed once on the PC. It shows the figures, the plan and the
// pictures of the task, and answers questions where the PC allows it. The talk is encrypted; how,
// says src/devicelink.js.
// The same file builds for a PC (make -C switch pc) to test it against a real QWS.
#include <SDL2/SDL.h>
#include <SDL2/SDL_image.h>
#include <SDL2/SDL_ttf.h>
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <jansson.h>
#define MBEDTLS_ALLOW_PRIVATE_ACCESS // version 3 hides the coordinates of a point
#include <mbedtls/version.h>
#include <mbedtls/bignum.h>
#include <mbedtls/ecp.h>
#include <mbedtls/gcm.h>
#include <mbedtls/hkdf.h>
#include <mbedtls/md.h>
#include <mbedtls/sha256.h>
#if MBEDTLS_VERSION_MAJOR >= 3 // the same functions, renamed
#define mbedtls_sha256_ret mbedtls_sha256
#define mbedtls_sha256_starts_ret mbedtls_sha256_starts
#define mbedtls_sha256_update_ret mbedtls_sha256_update
#define mbedtls_sha256_finish_ret mbedtls_sha256_finish
#endif
#include <netinet/in.h>
#include <poll.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#ifdef __SWITCH__
#include <switch.h>
#define CONFIG_DIR "sdmc:/switch/qws-monitor"
#else
#define CONFIG_DIR (getenv("QWS_MONITOR_DIR") ? getenv("QWS_MONITOR_DIR") : ".")
#endif

#ifndef APP_VERSION
#define APP_VERSION "0.0.0"
#endif

#define W 1280
#define H 720
#define PORT 8932
#define MAX_PC 6
#define BODY_MAX (2 * 1024 * 1024)

typedef struct { char name[48]; char ip[24]; char id[24]; int port; } Pc; // id: one QWS, whichever address it answers from
typedef struct { json_t *o; unsigned char to[32]; } Queued; // for one PC only, by its key: never for another one that is there by now
typedef enum { FINDING, CHOOSING, PAIRING, CONFIRMING, REFUSED, LIVE, LOST } Screen;
typedef unsigned char u8x;

// Shared between the network thread and the screen, under `lock`.
static SDL_mutex *lock;
static struct {
  Screen screen;
  Pc pcs[MAX_PC];
  int npcs, pick;       // pick: the one asked for now, -1 for none
  char pin[8], note[160];
  char manual[24];      // an address the user typed
  int pcWanted;         // a known PC the user chose, -2 a new one, -1 none
  bool wantMenu;        // the menu page is on screen
  json_t *menu;         // the newest menu, until the screen takes it
  bool wantAll;         // the page with all PCs is on screen
  json_t *all;          // what the PC says of itself and the others, until the screen takes it
  bool allOld;          // its QWS does not know that yet
  Queued order;         // something to steer
  char done[160];       // what became of it
  bool doneBad;
  json_t *data;         // the last figures
  Uint32 dataAt;
  u8x dataFrom[32];     // the PC it came from
  char wanted[96];      // the picture to show, by its name
  char have[96];        // the one in `pic`
  bool gone;            // that one can't be shown
  int confirm;          // after pairing: 0 not asked, 1 yes, 2 no
  Uint32 confirmAt;     // since when that question is on screen (0: not drawn yet)
  bool replaces;        // other PCs are known already
  void *pic;            // its JPEG, until the screen takes it
  size_t picLen;
  Queued reply;         // an answer to send
  char said[160];       // what QWS said to the last answer
  bool wantChat;        // the chat page is on screen
  json_t *chat;         // the newest chat, until the screen takes it
  Queued message;       // a message to send
  int sent;             // what became of it: 0 on its way, 1 arrived, 2 not
  int update;           // 0 nothing, 1 wanted by the user, 2 running, 3 done, 4 failed
  int updatePct;
  char updateNote[160];
  bool dirty, quit, again; // again: search anew
} S = { .pick = -1, .pcWanted = -1, .dirty = true };

static u8x secret[32], mine[32]; // this device's key pair
// The PCs this console was allowed by, each known by its public key. `cur` is the one on screen;
// the network thread alone changes them, with `lock` held.
#define MAX_KNOWN 6
typedef struct { u8x pub[32]; char name[48]; char ip[24], home[24], away[24]; int port; } Known; // ip: where it answered last
static Known known[MAX_KNOWN];
static int nKnown, cur = -1;
static int searchPort = PORT;

// ---------- settings on the SD card ----------
static void randomBytes(unsigned char *b, size_t n) {
#ifdef __SWITCH__
  randomGet(b, n);
#else
  FILE *f = fopen("/dev/urandom", "rb");
  if (!f || fread(b, 1, n, f) != n) exit(1);
  fclose(f);
#endif
}
static void configPath(char *out, size_t n) { snprintf(out, n, "%s/config.json", CONFIG_DIR); }
static void toHex(char *out, const u8x *b, size_t n) { for (size_t i = 0; i < n; i++) sprintf(out + i * 2, "%02x", b[i]); }
static bool fromHex(u8x *out, const char *h, size_t n) {
  if (!h || strlen(h) != n * 2 || strspn(h, "0123456789abcdef") != n * 2) return false;
  for (size_t i = 0; i < n; i++) { unsigned v; sscanf(h + i * 2, "%2x", &v); out[i] = (u8x)v; }
  return true;
}
static int rng(void *x, unsigned char *b, size_t n) { (void)x; randomBytes(b, n); return 0; }
// X25519: out = scalar times point (NULL: the base point). False for a worthless point.
static bool x25519(u8x *out, const u8x *scalar, const u8x *point) {
  mbedtls_ecp_group g;
  mbedtls_mpi d;
  mbedtls_ecp_point p, r;
  mbedtls_ecp_group_init(&g);
  mbedtls_mpi_init(&d);
  mbedtls_ecp_point_init(&p);
  mbedtls_ecp_point_init(&r);
  u8x k[32], u[32];
  memcpy(k, scalar, 32);
  k[0] &= 248; k[31] &= 127; k[31] |= 64;
  bool ok = !mbedtls_ecp_group_load(&g, MBEDTLS_ECP_DP_CURVE25519) && !mbedtls_mpi_read_binary_le(&d, k, 32);
  if (ok && point) {
    memcpy(u, point, 32);
    u[31] &= 127;
    ok = !mbedtls_mpi_read_binary_le(&p.X, u, 32) && !mbedtls_mpi_lset(&p.Z, 1) && !mbedtls_mpi_mod_mpi(&p.X, &p.X, &g.P) && mbedtls_mpi_cmp_int(&p.X, 1) > 0;
  }
  ok = ok && !mbedtls_ecp_mul(&g, &r, &d, point ? &p : &g.G, rng, NULL) && !mbedtls_mpi_write_binary_le(&r.X, out, 32);
  u8x any = 0;
  for (int i = 0; ok && i < 32; i++) any |= out[i];
  memset(k, 0, sizeof k);
  mbedtls_ecp_point_free(&r);
  mbedtls_ecp_point_free(&p);
  mbedtls_mpi_free(&d);
  mbedtls_ecp_group_free(&g);
  return ok && any;
}
// Text cut to fit, never in the middle of a letter: half a letter cannot be saved.
static void fit(char *out, size_t n, const char *t) {
  size_t l = strlen(t);
  if (l >= n) { l = n - 1; while (l && ((unsigned char)t[l] & 0xC0) == 0x80) l--; }
  memmove(out, t, l);
  memset(out + l, 0, n - l);
}
static int savedCur = -1; // the last used PC as the file has it
static int leaves(void) { return nKnown < MAX_KNOWN ? -1 : savedCur == 0 ? 1 : 0; } // who makes room for a new one: the oldest, but not the one in use
static void saveConfig(void) {
  mkdir(CONFIG_DIR, 0777);
  char path[256], fresh[264], hex[65];
  configPath(path, sizeof path);
  snprintf(fresh, sizeof fresh, "%s.new", path);
  toHex(hex, secret, 32);
  json_t *pcs = json_array(), *j = json_pack("{s:s, s:i, s:i, s:o}", "secret", hex, "port", searchPort, "last", cur, "pcs", pcs);
  for (int i = 0; i < nKnown; i++) {
    Known *k = &known[i];
    toHex(hex, k->pub, 32);
    json_array_append_new(pcs, json_pack("{s:s, s:s, s:s, s:s, s:s, s:i}", "pub", hex, "name", k->name, "ip", k->ip, "home", k->home, "away", k->away, "port", k->port));
  }
  // A whole new file first: an interruption must not cost the key and every PC.
  if (j && !json_dump_file(j, fresh, JSON_INDENT(2)) && rename(fresh, path)) { remove(path); rename(fresh, path); } // the SD card does not replace a file by renaming
  json_decref(j);
  savedCur = cur;
}
static void copyText(char *out, size_t n, json_t *o, const char *k) { const char *t = json_string_value(json_object_get(o, k)); snprintf(out, n, "%s", t ? t : ""); }
static bool loadConfig(void) {
  char path[256];
  configPath(path, sizeof path);
  json_t *j = json_load_file(path, 0, NULL);
  if (!j) { // interrupted between the two: the new file takes its place, so the next save does not write over the only good one
    char fresh[264];
    snprintf(fresh, sizeof fresh, "%s.new", path);
    j = json_load_file(fresh, 0, NULL);
    if (j) { remove(path); rename(fresh, path); }
  }
  bool have = fromHex(secret, json_string_value(json_object_get(j, "secret")), 32);
  int port = (int)json_integer_value(json_object_get(j, "port"));
  if (port > 0 && port < 65536) searchPort = port;
  json_t *pcs = json_object_get(j, "pcs");
  for (size_t i = 0; have && i < json_array_size(pcs) && nKnown < MAX_KNOWN; i++) {
    json_t *o = json_array_get(pcs, i);
    Known *k = &known[nKnown];
    if (!fromHex(k->pub, json_string_value(json_object_get(o, "pub")), 32)) continue;
    copyText(k->name, sizeof k->name, o, "name");
    copyText(k->ip, sizeof k->ip, o, "ip");
    copyText(k->home, sizeof k->home, o, "home");
    copyText(k->away, sizeof k->away, o, "away");
    k->port = (int)json_integer_value(json_object_get(o, "port"));
    if (k->port <= 0 || k->port > 65535) k->port = PORT;
    nKnown++;
  }
  if (have && !nKnown && fromHex(known[0].pub, json_string_value(json_object_get(j, "pc")), 32)) { // from version 0.83 and 0.84: one PC
    strcpy(known[0].name, "your PC");
    copyText(known[0].ip, sizeof known[0].ip, j, "ip");
    known[0].port = searchPort;
    nKnown = 1;
  }
  cur = json_is_integer(json_object_get(j, "last")) ? (int)json_integer_value(json_object_get(j, "last")) : 0;
  if (cur < 0 || cur >= nKnown) cur = nKnown ? 0 : -1;
  savedCur = cur;
  json_decref(j);
  if (!have) { randomBytes(secret, 32); nKnown = 0; cur = -1; }
  if (!x25519(mine, secret, NULL)) return false;
  if (!have) saveConfig();
  return true;
}

// ---------- network ----------
static bool waitFor(int fd, short what, int ms) {
  struct pollfd p = { .fd = fd, .events = what };
  return poll(&p, 1, ms) > 0 && (p.revents & what);
}
// One POST. Returns the status and the body (to free, with a 0 after it), or 0 when the PC did not answer.
static int request(const Pc *pc, const char *path, const void *data, size_t len, char **body, size_t *bodyLen) {
  *body = NULL;
  *bodyLen = 0;
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) return 0;
  struct sockaddr_in to = { .sin_family = AF_INET, .sin_port = htons(pc->port) };
  int status = 0;
  char *buf = NULL;
  if (inet_pton(AF_INET, pc->ip, &to.sin_addr) != 1) goto end;
  fcntl(fd, F_SETFL, fcntl(fd, F_GETFL, 0) | O_NONBLOCK);
  if (connect(fd, (struct sockaddr *)&to, sizeof to) < 0 && errno != EINPROGRESS) goto end;
  if (!waitFor(fd, POLLOUT, 2500)) goto end;
  int err = 0;
  socklen_t errLen = sizeof err;
  if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &errLen) < 0 || err) goto end;
  char head[256];
  int n = snprintf(head, sizeof head, "POST %s HTTP/1.0\r\nHost: %s\r\nContent-Length: %u\r\nConnection: close\r\n\r\n", path, pc->ip, (unsigned)len);
  for (int part = 0; part < 2; part++) {
    const char *p = part ? data : head;
    size_t all = part ? len : (size_t)n;
    for (size_t sent = 0; sent < all;) {
      if (!waitFor(fd, POLLOUT, 2500)) goto end;
      ssize_t k = send(fd, p + sent, all - sent, 0);
      if (k < 0) { if (errno == EAGAIN || errno == EWOULDBLOCK) continue; goto end; }
      sent += k;
    }
  }
  buf = malloc(BODY_MAX + 1);
  if (!buf) goto end;
  int got = 0;
  Uint32 begin = SDL_GetTicks();
  while (got < BODY_MAX && SDL_GetTicks() - begin < 9000) {
    if (!waitFor(fd, POLLIN, 8000)) goto end;
    ssize_t k = recv(fd, buf + got, BODY_MAX - got, 0);
    if (k < 0) { if (errno == EAGAIN || errno == EWOULDBLOCK) continue; goto end; }
    if (k == 0) break;
    got += k;
  }
  buf[got] = 0;
  char *split = strstr(buf, "\r\n\r\n");
  if (split && sscanf(buf, "HTTP/%*d.%*d %d", &status) == 1) {
    split += 4;
    *bodyLen = got - (split - buf);
    *body = malloc(*bodyLen + 1);
    if (*body) memcpy(*body, split, *bodyLen + 1);
    else status = 0;
  } else status = 0;
end:
  free(buf);
  close(fd);
  return status;
}

// ---------- the private line (src/devicelink.js has the other side) ----------
static struct { bool up; u8x sid[8], toQws[32], toDevice[32], pc[32]; Uint64 n; char pin[8]; } L;

static bool hello(const Pc *pc) {
  char hex[65], msg[256], *body = NULL;
  size_t len;
  u8x commit[32], theirs[32], rand[32], check[32], shared[32], salt[64], info[13 + 64], keys[64];
  bool ok = false;
  L.up = false;
  toHex(hex, mine, 32);
  int n = snprintf(msg, sizeof msg, "{\"pub\":\"%s\"}", hex);
  int status = request(pc, "/v2/hello", msg, n, &body, &len);
  json_t *j = status == 200 && len < 1024 ? json_loads(body, 0, NULL) : NULL;
  ok = fromHex(L.sid, json_string_value(json_object_get(j, "sid")), 8) && fromHex(L.pc, json_string_value(json_object_get(j, "pub")), 32) && fromHex(commit, json_string_value(json_object_get(j, "commit")), 32);
  json_decref(j);
  free(body);
  if (!ok) return false;
  randomBytes(rand, 32);
  toHex(hex, rand, 32);
  char sid[17];
  toHex(sid, L.sid, 8);
  n = snprintf(msg, sizeof msg, "{\"sid\":\"%s\",\"rand\":\"%s\"}", sid, hex);
  status = request(pc, "/v2/hello", msg, n, &body, &len);
  j = status == 200 && len < 1024 ? json_loads(body, 0, NULL) : NULL;
  ok = fromHex(theirs, json_string_value(json_object_get(j, "rand")), 32);
  json_decref(j);
  free(body);
  if (!ok || mbedtls_sha256_ret(theirs, 32, check, 0) || memcmp(check, commit, 32)) return false; // it chose its number after seeing ours
  if (!x25519(shared, secret, L.pc)) return false;
  memcpy(salt, rand, 32);
  memcpy(salt + 32, theirs, 32);
  memcpy(info, "qws-monitor 2", 13);
  memcpy(info + 13, mine, 32);
  memcpy(info + 45, L.pc, 32);
  ok = !mbedtls_hkdf(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), salt, 64, shared, 32, info, sizeof info, keys, 64);
  memset(shared, 0, sizeof shared);
  if (!ok) return false;
  memcpy(L.toQws, keys, 32);
  memcpy(L.toDevice, keys + 32, 32);
  u8x all[6 + 128];
  memcpy(all, "digits", 6);
  memcpy(all + 6, mine, 32);
  memcpy(all + 38, L.pc, 32);
  memcpy(all + 70, salt, 64);
  mbedtls_sha256_ret(all, sizeof all, check, 0);
  unsigned v = ((unsigned)check[0] << 24 | check[1] << 16 | check[2] << 8 | check[3]) % 1000000u;
  snprintf(L.pin, sizeof L.pin, "%06u", v);
  L.n = 0;
  L.up = true;
  return true;
}
// Sends one message and returns the decrypted reply (to free, with a 0 after it): 'J' and JSON, or
// 'P' and a JPEG. NULL: no answer, and *status says why (0: nobody there).
// Everything but pairing goes to the PC that was compared by its digits and to nobody else, also
// when a session has to begin anew in the middle. An answer is sent once: never again by itself.
enum { PAIR, ASKING, ONCE };
static bool trusted(void) { return cur >= 0 && !memcmp(known[cur].pub, L.pc, 32); }
static int knownAs(const u8x *pub) { for (int i = 0; i < nKnown; i++) if (!memcmp(known[i].pub, pub, 32)) return i; return -1; }
static char *talk(const Pc *pc, json_t *msg, size_t *outLen, int *status, int how) {
  char *out = NULL, *body = NULL;
  size_t bodyLen;
  *status = 0;
  for (int tries = 0; tries < (how == ASKING ? 2 : 1) && !out; tries++) {
    if (!L.up && !hello(pc)) return NULL;
    if (how != PAIR && !trusted()) return NULL;
    char *plain = json_dumps(msg, JSON_COMPACT);
    if (!plain) return NULL;
    size_t n = strlen(plain);
    u8x *pack = malloc(16 + n + 16), nonce[12] = { 0 };
    mbedtls_gcm_context g;
    mbedtls_gcm_init(&g);
    L.n++;
    for (int i = 0; i < 8; i++) nonce[4 + i] = (u8x)(L.n >> (56 - 8 * i));
    if (pack) {
      memcpy(pack, L.sid, 8);
      memcpy(pack + 8, nonce + 4, 8);
      mbedtls_gcm_setkey(&g, MBEDTLS_CIPHER_ID_AES, L.toQws, 256);
      mbedtls_gcm_crypt_and_tag(&g, MBEDTLS_GCM_ENCRYPT, n, nonce, 12, L.sid, 8, (u8x *)plain, pack + 16, 16, pack + 16 + n);
      *status = request(pc, "/v2/msg", pack, 32 + n, &body, &bodyLen);
      if (*status == 200 && bodyLen > 16) {
        out = malloc(bodyLen);
        mbedtls_gcm_setkey(&g, MBEDTLS_CIPHER_ID_AES, L.toDevice, 256);
        if (out && mbedtls_gcm_auth_decrypt(&g, bodyLen - 16, nonce, 12, L.sid, 8, (u8x *)body + bodyLen - 16, 16, (u8x *)body, (u8x *)out)) { free(out); out = NULL; }
        if (out) { out[bodyLen - 16] = 0; *outLen = bodyLen - 16; }
      }
    }
    mbedtls_gcm_free(&g);
    free(pack);
    free(plain);
    free(body);
    body = NULL;
    if (!out) L.up = false; // QWS was started anew, or something was lost: a new session
    if (!out && !*status) return NULL;
  }
  return out;
}
static json_t *talkJson(const Pc *pc, json_t *msg, int *status, int how) { // takes msg
  size_t len;
  char *r = talk(pc, msg, &len, status, how);
  json_decref(msg);
  json_t *j = r && r[0] == 'J' ? json_loads(r + 1, 0, NULL) : NULL;
  free(r);
  return j;
}

static bool quitting(void) { SDL_LockMutex(lock); bool q = S.quit; SDL_UnlockMutex(lock); return q; }
static void show(Screen s, const char *fmt, ...) {
  va_list a;
  va_start(a, fmt);
  SDL_LockMutex(lock);
  S.screen = s;
  if (S.update == 1) S.update = 0; // wanted, but the PC is away
  vsnprintf(S.note, sizeof S.note, fmt, a);
  S.dirty = true;
  SDL_UnlockMutex(lock);
  va_end(a);
}
static void addPc(const char *name, const char *ip, int port, const char *id) {
  SDL_LockMutex(lock);
  int i = 0;
  while (i < S.npcs && strcmp(S.pcs[i].ip, ip) && !(id[0] && !strcmp(S.pcs[i].id, id))) i++;
  if (i == S.npcs && i < MAX_PC) {
    snprintf(S.pcs[i].name, sizeof S.pcs[i].name, "%s", name);
    snprintf(S.pcs[i].ip, sizeof S.pcs[i].ip, "%s", ip);
    snprintf(S.pcs[i].id, sizeof S.pcs[i].id, "%s", id);
    S.pcs[i].port = port;
    S.npcs++;
    S.dirty = true;
  }
  SDL_UnlockMutex(lock);
}
// Calls out on the network and listens for answers for `ms`.
static void search(int ms) {
  int fd = socket(AF_INET, SOCK_DGRAM, 0);
  if (fd < 0) return;
  int yes = 1;
  setsockopt(fd, SOL_SOCKET, SO_BROADCAST, &yes, sizeof yes);
  struct sockaddr_in to = { .sin_family = AF_INET, .sin_port = htons(searchPort), .sin_addr.s_addr = htonl(INADDR_BROADCAST) };
  const char *ask = "QWS-MONITOR?";
  sendto(fd, ask, strlen(ask), 0, (struct sockaddr *)&to, sizeof to);
#ifdef __SWITCH__
  u32 ip = 0, mask = 0, gw = 0, d1 = 0, d2 = 0;
  if (R_SUCCEEDED(nifmGetCurrentIpConfigInfo(&ip, &mask, &gw, &d1, &d2)) && mask) { // the broadcast address of this network: some routers drop the general one
    to.sin_addr.s_addr = ip | ~mask;
    sendto(fd, ask, strlen(ask), 0, (struct sockaddr *)&to, sizeof to);
  }
#else
  for (int i = 0; i < 2; i++) { // for the test: this PC, at two of its addresses
    to.sin_addr.s_addr = htonl(INADDR_LOOPBACK + i);
    sendto(fd, ask, strlen(ask), 0, (struct sockaddr *)&to, sizeof to);
  }
#endif
  Uint32 begin = SDL_GetTicks();
  while ((int)(SDL_GetTicks() - begin) < ms) {
    if (!waitFor(fd, POLLIN, 200)) continue;
    char buf[512];
    struct sockaddr_in from;
    socklen_t len = sizeof from;
    ssize_t n = recvfrom(fd, buf, sizeof buf - 1, 0, (struct sockaddr *)&from, &len);
    if (n <= 0) continue;
    buf[n] = 0;
    json_t *j = json_loads(buf, 0, NULL);
    const char *name = json_string_value(json_object_get(j, "name"));
    const char *id = json_string_value(json_object_get(j, "id"));
    int port = (int)json_integer_value(json_object_get(j, "port"));
    char ipText[24];
    if (json_integer_value(json_object_get(j, "qws")) == 1 && name && port > 0 && port < 65536 && inet_ntop(AF_INET, &from.sin_addr, ipText, sizeof ipText)) addPc(name, ipText, port, id ? id : "");
    json_decref(j);
  }
  close(fd);
}

static void nap(int ms) { for (; ms > 0 && !quitting(); ms -= 100) SDL_Delay(100); }

static u8x seenPc[32]; // the PC whose figures the user has before them (the screen's thread)
// `lock` is held. Only while that PC is there: nothing is carried out much later.
static bool queueUp(Queued *q, json_t *o) {
  json_decref(q->o);
  q->o = NULL;
  if (o && (S.screen != LIVE || memcmp(seenPc, S.dataFrom, 32))) { json_decref(o); o = NULL; }
  q->o = o;
  memcpy(q->to, seenPc, 32);
  return o != NULL;
}
static void unsent(Queued *q) {
  if (!q->o) return;
  const char *why = "Not sent: the PC is not there any more.";
  json_decref(q->o);
  q->o = NULL;
  if (q == &S.order) { snprintf(S.done, sizeof S.done, "%s", why); S.doneBad = true; }
  else snprintf(S.said, sizeof S.said, "%s", why);
  if (q == &S.message) S.sent = 2;
  S.dirty = true;
}
static void dropQueue(void) {
  SDL_LockMutex(lock);
  unsent(&S.reply);
  unsent(&S.message);
  unsent(&S.order);
  SDL_UnlockMutex(lock);
}
static json_t *take(Queued *q) { // `lock` is held
  if (q->o && memcmp(q->to, L.pc, 32)) unsent(q);
  json_t *o = q->o;
  q->o = NULL;
  return o;
}
// An answer of the user goes out first; then the picture that is wanted.
static void errands(const Pc *pc) {
  int status;
  SDL_LockMutex(lock);
  json_t *reply = take(&S.reply);
  char want[96];
  strcpy(want, strcmp(S.wanted, S.have) ? S.wanted : "");
  SDL_UnlockMutex(lock);
  if (reply) {
    json_t *j = talkJson(pc, reply, &status, ONCE);
    const char *e = json_string_value(json_object_get(j, "error"));
    SDL_LockMutex(lock);
    snprintf(S.said, sizeof S.said, "%s", e ? e : j ? "" : "The answer did not get through. Try again.");
    S.dirty = true;
    SDL_UnlockMutex(lock);
    json_decref(j);
  }
  if (want[0]) {
    size_t len = 0;
    json_t *msg = json_pack("{s:s, s:s}", "do", "picture", "name", want);
    char *r = talk(pc, msg, &len, &status, ASKING);
    json_decref(msg);
    if (r && r[0] == 'P' && len > 1) {
      SDL_LockMutex(lock);
      free(S.pic);
      S.pic = malloc(len - 1);
      S.picLen = S.pic ? len - 1 : 0;
      if (S.pic) memcpy(S.pic, r + 1, len - 1);
      strcpy(S.have, want);
      S.gone = false;
      S.dirty = true;
      SDL_UnlockMutex(lock);
    } else if (r) { // it is gone: not asked for again
      SDL_LockMutex(lock);
      strcpy(S.have, want);
      S.gone = true;
      S.dirty = true;
      SDL_UnlockMutex(lock);
    }
    free(r);
  }
}
// ---------- updating itself, from the PC ----------
static char self[256]; // this app's own file on the SD card
static const char *myVersion(void) {
#ifndef __SWITCH__
  if (getenv("QWS_MONITOR_VERSION")) return getenv("QWS_MONITOR_VERSION");
#endif
  return APP_VERSION;
}
static int newer(const char *a, const char *b) { // is version a newer than b?
  int x[3] = { 0 }, y[3] = { 0 };
  if (sscanf(a, "%d.%d.%d", x, x + 1, x + 2) != 3 || sscanf(b, "%d.%d.%d", y, y + 1, y + 2) != 3) return 0;
  for (int i = 0; i < 3; i++) if (x[i] != y[i]) return x[i] > y[i];
  return 0;
}
static void updateState(int st, int pct, const char *note) {
  SDL_LockMutex(lock);
  S.update = st;
  S.updatePct = pct;
  snprintf(S.updateNote, sizeof S.updateNote, "%s", note);
  S.dirty = true;
  SDL_UnlockMutex(lock);
}
// Fetches the app that fits this QWS, checks it as a whole, and only then puts it in place of its own file.
static void update(const Pc *pc) {
  char part[280], old[280], note[160] = "The update did not get through. Nothing was changed.";
  json_t *j = NULL;
  int status;
  if (!self[0]) { updateState(4, 0, "This app does not know where its own file is. Copy the new one to the SD card by hand."); return; }
  updateState(2, 0, "Your PC is fetching the new version…");
  for (int i = 0; i < 60 && !quitting(); i++) {
    json_decref(j);
    j = talkJson(pc, json_pack("{s:s}", "do", "update"), &status, ASKING);
    if (!j || !json_is_true(json_object_get(j, "wait"))) break;
    nap(500);
  }
  const char *err = json_string_value(json_object_get(j, "error")), *ver = json_string_value(json_object_get(j, "version"));
  long size = (long)json_integer_value(json_object_get(j, "size"));
  u8x want[32], sum[32];
  snprintf(part, sizeof part, "%s.new", self);
  snprintf(old, sizeof old, "%s.old", self);
  if (err) snprintf(note, sizeof note, "%s", err);
  else if (ver && !newer(ver, myVersion())) snprintf(note, sizeof note, "This is the newest version already.");
  if (err || !ver || !newer(ver, myVersion()) || size < 1024 || size > 64L * 1024 * 1024 || !fromHex(want, json_string_value(json_object_get(j, "sha256")), 32)) { json_decref(j); updateState(4, 0, note); return; }
  FILE *f = fopen(part, "wb");
  mbedtls_sha256_context h;
  mbedtls_sha256_init(&h);
  mbedtls_sha256_starts_ret(&h, 0);
  long at = 0;
  bool card = f != NULL; // did the SD card take it?
  while (f && at < size && !quitting()) {
    size_t len = 0;
    json_t *msg = json_pack("{s:s, s:I}", "do", "update", "at", (json_int_t)at);
    char *r = talk(pc, msg, &len, &status, ASKING);
    json_decref(msg);
    bool ok = r && r[0] == 'P' && len > 1 && (long)(len - 1) <= size - at;
    if (ok && fwrite(r + 1, 1, len - 1, f) != len - 1) ok = card = false;
    if (ok) { mbedtls_sha256_update_ret(&h, (u8x *)r + 1, len - 1); at += (long)len - 1; }
    free(r);
    if (!ok) break;
    updateState(2, (int)(100 * at / size), "Loading the new version…");
  }
  mbedtls_sha256_finish_ret(&h, sum);
  mbedtls_sha256_free(&h);
  bool good = f && at == size && !memcmp(sum, want, 32);
  if (f && fclose(f)) good = card = false;
  if (!card) strcpy(note, "The SD card is full or can't be written. Nothing was changed.");
  json_decref(j);
  if (good) {
    remove(old);
    good = !rename(self, old);
    if (good && rename(part, self)) {
      good = false;
#ifdef __SWITCH__
      fsdevCommitDevice("sdmc");
#endif
      if (rename(old, self)) { // not even the old one goes back: both copies stay, and the user is told
        updateState(4, 0, "The SD card refused the change. On it, rename qws-monitor.nro.old back to qws-monitor.nro.");
        return;
      }
    }
  }
  remove(part);
  if (good) remove(old);
#ifdef __SWITCH__
  fsdevCommitDevice("sdmc");
#endif
  updateState(good ? 3 : 4, 100, good ? "" : note);
}

// The chat page: a message of the user goes out first, then the chat comes, when it has changed.
static char chatRev[20];
static void chatErrands(const Pc *pc, bool may) {
  int status;
  SDL_LockMutex(lock);
  json_t *m = take(&S.message);
  bool want = S.wantChat;
  SDL_UnlockMutex(lock);
  if (m) {
    json_t *j = talkJson(pc, m, &status, ONCE);
    const char *e = json_string_value(json_object_get(j, "error"));
    bool ok = j && json_is_true(json_object_get(j, "ok"));
    SDL_LockMutex(lock);
    S.sent = ok ? 1 : 2;
    snprintf(S.said, sizeof S.said, "%s", ok ? "" : e ? e : "It did not get through. Send it again.");
    S.dirty = true;
    SDL_UnlockMutex(lock);
    json_decref(j);
  }
  if (!want || !may) return;
  json_t *j = talkJson(pc, json_pack("{s:s, s:s}", "do", "chat", "rev", chatRev), &status, ASKING);
  const char *rev = json_string_value(json_object_get(j, "rev"));
  if (rev && !json_is_true(json_object_get(j, "same"))) {
    snprintf(chatRev, sizeof chatRev, "%s", rev);
    SDL_LockMutex(lock);
    json_decref(S.chat);
    S.chat = json_incref(j);
    S.dirty = true;
    SDL_UnlockMutex(lock);
  }
  json_decref(j);
}

// What a known PC said about itself: its name and addresses, at home and over Tailscale.
static void remember(const Pc *pc, json_t *j) {
  json_t *at = json_object_get(j, "at");
  Known k = known[cur];
  const char *name = json_string_value(json_object_get(j, "pc")), *home = json_string_value(json_array_get(json_object_get(at, "home"), 0)), *away = json_string_value(json_object_get(at, "away"));
  if (name) fit(k.name, sizeof k.name, name);
  if (home && *home) fit(k.home, sizeof k.home, home);
  if (at) fit(k.away, sizeof k.away, away ? away : "");
  fit(k.ip, sizeof k.ip, pc->ip);
  k.port = pc->port;
  if (!memcmp(&k, &known[cur], sizeof k) && savedCur == cur) return;
  SDL_LockMutex(lock);
  known[cur] = k;
  SDL_UnlockMutex(lock);
  saveConfig();
}
// The menu page: an order of the user goes out first, then the lists come.
static void menuErrands(const Pc *pc, bool may) {
  int status;
  SDL_LockMutex(lock);
  json_t *o = take(&S.order);
  bool want = S.wantMenu;
  SDL_UnlockMutex(lock);
  if (o) {
    json_t *j = talkJson(pc, o, &status, ONCE);
    const char *e = json_string_value(json_object_get(j, "error")), *note = json_string_value(json_object_get(j, "note"));
    SDL_LockMutex(lock);
    S.doneBad = !j || e;
    snprintf(S.done, sizeof S.done, "%s", e ? e : j ? (note ? note : "Done") : "It did not get through. Look whether it happened, then try again.");
    S.dirty = true;
    SDL_UnlockMutex(lock);
    json_decref(j);
  }
  if (!want || !may) return;
  json_t *j = talkJson(pc, json_pack("{s:s, s:s}", "do", "control", "op", "menu"), &status, ASKING);
  if (json_is_array(json_object_get(j, "chats"))) {
    SDL_LockMutex(lock);
    json_decref(S.menu);
    S.menu = json_incref(j);
    S.dirty = true;
    SDL_UnlockMutex(lock);
  }
  json_decref(j);
}
// All PCs: this one and those it works with, as it knows them.
static void allErrands(const Pc *pc) {
  static int beat;
  int status;
  SDL_LockMutex(lock);
  bool want = S.wantAll;
  SDL_UnlockMutex(lock);
  if (!want) { beat = 0; return; }
  if (beat++ % 3) return;
  json_t *j = talkJson(pc, json_pack("{s:s}", "do", "pcs"), &status, ASKING);
  if (!j) return;
  SDL_LockMutex(lock);
  bool ok = json_is_array(json_object_get(j, "pcs"));
  S.allOld = !ok;
  if (ok) { json_decref(S.all); S.all = json_incref(j); }
  S.dirty = true;
  SDL_UnlockMutex(lock);
  json_decref(j);
}
// Asks until the PC allows this console, then fetches the figures again and again.
static bool follow(Pc pc, int as) {
  int missed = 0;
  bool met = false;
  char compared[8] = ""; // the digits the user saw
  bool chatOk = false;    // may this console show the chat?
  L.up = false;
  chatRev[0] = 0;
  while (!quitting()) {
    SDL_LockMutex(lock);
    bool again = S.again;
    SDL_UnlockMutex(lock);
    if (again) return met;
    int status;
    bool there = L.up || hello(&pc);
    if (there && !met) { // who is it? That stays so for as long as this goes on
      int who = knownAs(L.pc);
      if (as >= 0 && who != as) { L.up = false; return false; } // another computer has this address now
      SDL_LockMutex(lock);
      cur = who;
      SDL_UnlockMutex(lock);
      met = true;
    }
    if (!there && !met && as >= 0) return false; // the next address
    if (there && cur >= 0 && !trusted()) { L.up = false; return met; } // another computer has this address by now: no pairing with it here
    bool ours = there && trusted();
    json_t *j = ours ? talkJson(&pc, json_pack("{s:s}", "do", "monitor"), &status, ASKING) : NULL;
    const char *err = json_string_value(json_object_get(j, "error"));
    if (j && json_object_get(j, "phase")) {
      missed = 0;
      remember(&pc, j);
      if (strcmp(pc.name, known[cur].name)) snprintf(pc.name, sizeof pc.name, "%s", known[cur].name);
      json_t *pics = json_object_get(j, "pictures");
      SDL_LockMutex(lock);
      if (memcmp(S.dataFrom, L.pc, 32)) { // nothing of another PC stays
        memcpy(S.dataFrom, L.pc, 32);
        json_decref(S.chat);
        json_decref(S.menu);
        json_decref(S.all);
        S.chat = S.menu = S.all = NULL;
        S.allOld = false;
        S.wanted[0] = S.have[0] = S.done[0] = S.said[0] = 0;
      }
      json_decref(S.data);
      S.data = json_incref(j);
      S.dataAt = SDL_GetTicks();
      if (!json_array_size(pics)) S.wanted[0] = 0;
      S.screen = LIVE;
      S.dirty = true;
      SDL_UnlockMutex(lock);
      errands(&pc);
      chatOk = json_is_true(json_object_get(j, "mayChat"));
      chatErrands(&pc, chatOk);
      menuErrands(&pc, json_is_true(json_object_get(j, "mayControl")));
      allErrands(&pc);
      SDL_LockMutex(lock);
      bool wantsUpdate = S.update == 1;
      SDL_UnlockMutex(lock);
      if (wantsUpdate) update(&pc);
    } else if (L.up && (!ours || (err && !strcmp(err, "pair")))) {
      json_decref(j);
      j = talkJson(&pc, json_pack("{s:s, s:s}", "do", "pair", "name", "Nintendo Switch"), &status, PAIR);
      const char *st = json_string_value(json_object_get(j, "state"));
      const char *name = json_string_value(json_object_get(j, "pc"));
      if (!name) name = pc.ip;
      if (st) missed = 0; else missed++;
      if (st && !strcmp(st, "waiting")) {
        SDL_LockMutex(lock);
        const char *pin = json_string_value(json_object_get(j, "pin"));
        snprintf(S.pin, sizeof S.pin, "%s", pin && strlen(pin) == 6 ? L.pin : ""); // always our own digits, never what was sent
        SDL_UnlockMutex(lock);
        strcpy(compared, L.pin);
        show(PAIRING, "%s", name);
      } else if (st && !strcmp(st, "allowed")) {
        if (!strcmp(compared, L.pin)) { // a PC is trusted only when the user says so here as well
          SDL_LockMutex(lock);
          S.confirm = 0;
          S.confirmAt = 0;
          S.replaces = nKnown > 0 && knownAs(L.pc) < 0;
          SDL_UnlockMutex(lock);
          show(CONFIRMING, "%s", name);
          int said = 0;
          while (!said && !quitting()) {
            SDL_Delay(50);
            SDL_LockMutex(lock);
            said = S.again ? 2 : S.confirm;
            SDL_UnlockMutex(lock);
          }
          if (said != 1) { json_decref(j); SDL_LockMutex(lock); S.again = true; SDL_UnlockMutex(lock); return met; }
          SDL_LockMutex(lock);
          int at = knownAs(L.pc);
          if (at < 0) {
            int out = leaves();
            if (out >= 0) { memmove(known + out, known + out + 1, (size_t)(nKnown - out - 1) * sizeof known[0]); nKnown--; }
            at = nKnown++;
            memset(&known[at], 0, sizeof known[at]);
          }
          memcpy(known[at].pub, L.pc, 32);
          fit(known[at].name, sizeof known[at].name, name);
          snprintf(known[at].ip, sizeof known[at].ip, "%s", pc.ip);
          known[at].port = pc.port;
          cur = at;
          SDL_UnlockMutex(lock);
          saveConfig();
        } else show(REFUSED, "%s knows this console, but this console does not know it. Remove it in QWS (Settings, Remote sessions), then press X.", name);
      } else if (st && !strcmp(st, "refused")) show(REFUSED, "%s did not allow this console. Press X to ask again in a minute.", name);
      else if (st && !strcmp(st, "busy")) show(REFUSED, "%s is asking about another device. This goes on by itself.", name);
    } else missed++;
    json_decref(j);
    if (missed >= 3) dropQueue();
    if (missed >= 3) show(LOST, "No answer from %s (%s). Is QWS 0.83 or newer running there?", pc.name, pc.ip);
    SDL_LockMutex(lock);
    bool hurry = S.reply.o || S.message.o || S.order.o || (S.wantChat && chatOk && !chatRev[0]) || strcmp(S.wanted, S.have);
    SDL_UnlockMutex(lock);
    if (missed >= 4 && met && cur >= 0) return met; // gone: another way to it, home or Tailscale, is tried
    nap(missed >= 3 ? 3000 : hurry ? 100 : 1000);
  }
  return met;
}

// A known PC, by every way to it: where it was last, at home, over Tailscale.
static bool visit(int i) {
  Known k = known[i];
  const char *ways[] = { k.ip, k.home, k.away };
  for (int w = 0; w < 3; w++) {
    if (!ways[w][0] || (w > 0 && !strcmp(ways[w], ways[0])) || (w > 1 && !strcmp(ways[w], ways[1]))) continue;
    Pc pc = { .port = k.port };
    snprintf(pc.ip, sizeof pc.ip, "%s", ways[w]);
    snprintf(pc.name, sizeof pc.name, "%s", k.name);
    if (follow(pc, i)) return true;
    SDL_LockMutex(lock);
    bool stop = S.again || S.quit || S.pick >= 0;
    SDL_UnlockMutex(lock);
    if (stop) return false;
  }
  return false;
}
// After a PC: the one that is known now, or the last one again.
static int settle(int last) {
  SDL_LockMutex(lock);
  if (cur >= 0) last = cur;
  else cur = last;
  SDL_UnlockMutex(lock);
  return last;
}
static int network(void *unused) {
  (void)unused;
  int last = cur; // the PC from last time first, and again after every stranger
  while (!quitting()) {
    dropQueue();
    SDL_LockMutex(lock);
    S.again = false;
    S.pick = -1;
    S.npcs = 0;
    int want = S.pcWanted == -2 ? -1 : S.pcWanted >= 0 && S.pcWanted < nKnown ? S.pcWanted : last; // -2: a new one
    S.pcWanted = -1;
    Pc typedPc = { .name = "your PC", .port = PORT };
    strcpy(typedPc.ip, S.manual);
    S.manual[0] = 0;
    if (typedPc.ip[0] || want < 0) cur = -1;
    SDL_UnlockMutex(lock);
    if (typedPc.ip[0]) { show(FINDING, "%s", ""); follow(typedPc, -1); last = settle(last); continue; }
    show(FINDING, "%s", want >= 0 ? known[want].name : "");
    if (want >= 0 && visit(want)) { last = settle(last); continue; } // it was there and is gone: from the start
    int tried = 0;
    for (int round = 1; !quitting(); round++) {
      search(1500);
      SDL_LockMutex(lock);
      if (S.again) { SDL_UnlockMutex(lock); break; }
      int n = S.npcs, pick = S.pick;
      // Of itself only the PC that is meant, or the very first one. Any other is the user's choice:
      // on a network of strangers somebody may answer who is none of theirs.
      if (n == 1 && pick < 0 && !nKnown) pick = S.pick = 0;
      Pc pcs[MAX_PC];
      memcpy(pcs, S.pcs, sizeof pcs);
      SDL_UnlockMutex(lock);
      if (pick >= 0 && pick < n) {
        SDL_LockMutex(lock);
        cur = -1;
        SDL_UnlockMutex(lock);
        follow(pcs[pick], -1);
        last = settle(last);
        break;
      }
      bool back = false;
      if (want >= 0) {
        for (; tried < n && !back; tried++) back = follow(pcs[tried], want); // it may have a new address at home
        if (!back && round % 3 == 0) { tried = 0; back = visit(want); } // Tailscale may have come up
      }
      if (back) { last = settle(last); break; }
      SDL_LockMutex(lock);
      if (n && S.screen != CHOOSING) { S.screen = CHOOSING; S.dirty = true; }
      SDL_UnlockMutex(lock);
    }
  }
  return 0;
}

// ---------- drawing ----------
static SDL_Renderer *R;
typedef struct { Uint8 r, g, b; } Color;
static const Color BG = { 18, 18, 21 }, PANEL = { 28, 28, 34 }, LINE = { 46, 46, 56 }, TEXT = { 236, 236, 241 }, DIM = { 160, 160, 174 }, FAINT = { 112, 112, 128 }, ACCENT = { 139, 108, 255 }, GREEN = { 62, 200, 110 }, YELLOW = { 226, 178, 62 }, RED = { 240, 96, 96 };
enum { F16, F20, F26, F38, F72, NFONT };
static const int SIZES[NFONT] = { 16, 20, 26, 38, 72 };
static TTF_Font *fonts[NFONT];

static void fill(int x, int y, int w, int h, Color c) { SDL_SetRenderDrawColor(R, c.r, c.g, c.b, 255); SDL_Rect q = { x, y, w, h }; SDL_RenderFillRect(R, &q); }
static void panel(int x, int y, int w, int h) { fill(x, y, w, h, LINE); fill(x + 1, y + 1, w - 2, h - 2, PANEL); }
// Draws one line of text, cut with … at `max`. align: 0 left, 1 centre, 2 right. Returns its width.
static int text(int font, int x, int y, int max, int align, Color c, const char *t) {
  if (!t || !*t || max < 8) return 0;
  char buf[256];
  snprintf(buf, sizeof buf, "%s", t);
  int w = 0, h = 0;
  TTF_SizeUTF8(fonts[font], buf, &w, &h);
  size_t n = strlen(buf);
  if (n > sizeof buf - 8) n = sizeof buf - 8;
  while (w > max && n > 1) {
    do n--; while (n > 0 && ((unsigned char)buf[n] & 0xC0) == 0x80); // whole characters only
    strcpy(buf + n, "…");
    TTF_SizeUTF8(fonts[font], buf, &w, &h);
  }
  SDL_Surface *s = TTF_RenderUTF8_Blended(fonts[font], buf, (SDL_Color){ c.r, c.g, c.b, 255 });
  if (!s) return 0;
  SDL_Texture *tx = SDL_CreateTextureFromSurface(R, s);
  SDL_Rect q = { align == 1 ? x + (max - s->w) / 2 : align == 2 ? x + max - s->w : x, y, s->w, s->h };
  SDL_RenderCopy(R, tx, NULL, &q);
  w = s->w;
  SDL_DestroyTexture(tx);
  SDL_FreeSurface(s);
  return w;
}
static int textf(int font, int x, int y, int max, int align, Color c, const char *fmt, ...) {
  char b[256];
  va_list a;
  va_start(a, fmt);
  vsnprintf(b, sizeof b, fmt, a);
  va_end(a);
  return text(font, x, y, max, align, c, b);
}
static void bar(int x, int y, int w, int h, double share, Color c) {
  fill(x, y, w, h, BG);
  if (!(share > 0)) return;
  fill(x, y, (int)(w * (share > 1 ? 1 : share)), h, c);
}
static void chart(json_t *list, int x, int y, int w, int h, double top) {
  int n = (int)json_array_size(list);
  if (n < 2) return;
  double max = top;
  if (max <= 0) for (int i = 0; i < n; i++) { double v = json_number_value(json_array_get(list, i)); if (v > max) max = v; }
  if (max <= 0) max = 1;
  SDL_SetRenderDrawColor(R, ACCENT.r, ACCENT.g, ACCENT.b, 255);
  for (int i = 1; i < n; i++) {
    double a = json_number_value(json_array_get(list, i - 1)) / max, b = json_number_value(json_array_get(list, i)) / max;
    if (a > 1) a = 1;
    if (b > 1) b = 1;
    int x1 = x + w * (i - 1) / (n - 1), x2 = x + w * i / (n - 1), y1 = y + h - (int)(a * h), y2 = y + h - (int)(b * h);
    SDL_RenderDrawLine(R, x1, y1, x2, y2);
    SDL_RenderDrawLine(R, x1, y1 + 1, x2, y2 + 1);
  }
}
static double num(json_t *o, const char *k) { return json_number_value(json_object_get(o, k)); }
static const char *str(json_t *o, const char *k) { const char *s = json_string_value(json_object_get(o, k)); return s ? s : ""; }
static const char *kilo(double n, char *b, size_t z) { snprintf(b, z, n >= 1000 ? "%.0fK" : "%.0f", n >= 1000 ? n / 1000 : n); return b; }
static const char *rate(double mb, char *b, size_t z) { if (mb >= 1000) snprintf(b, z, "%.1f GB/s", mb / 1000); else snprintf(b, z, "%.0f MB/s", mb); return b; }
static const char *span(int s, char *b, size_t z) { if (s >= 3600) snprintf(b, z, "%d h %d min", s / 3600, s / 60 % 60); else if (s >= 60) snprintf(b, z, "%d min %d s", s / 60, s % 60); else snprintf(b, z, "%d s", s); return b; }

static void tile(int x, const char *title, const char *value, const char *sub) {
  panel(x, 118, 405, 112);
  text(F16, x + 14, 126, 370, 0, DIM, title);
  text(F38, x + 14, 146, 240, 0, TEXT, value);
  text(F16, x + 14, 198, 240, 0, FAINT, sub);
}
static void drawLive(json_t *d, bool stale) {
  char a[64], b[64], c[160];
  bool busy = json_is_true(json_object_get(d, "busy"));
  const char *phase = str(d, "phase");
  Color dot = stale ? RED : !strcmp(phase, "waiting") ? YELLOW : busy ? GREEN : FAINT;
  fill(20, 28, 14, 14, dot);
  int w = text(F38, 46, 10, 520, 0, TEXT, stale ? "No answer" : str(d, "label"));
  const char *node = str(d, "node");
  snprintf(c, sizeof c, "%s%s%s", str(d, "model"), node[0] ? " on " : "", node);
  text(F20, 46 + w + 18, 26, 560 - w, 0, DIM, c);
  text(F20, 760, 14, 500, 2, DIM, str(d, "pc"));
  if (num(d, "seconds") > 0) textf(F16, 760, 40, 500, 2, FAINT, "%s %s, %d steps", busy ? "running" : "took", span((int)num(d, "seconds"), a, sizeof a), (int)num(d, "steps"));
  json_t *plan = json_object_get(d, "plan");
  double total = num(plan, "total"), done = num(plan, "done");
  if (total > 0) {
    textf(F20, 20, 66, 130, 0, TEXT, "Plan %d/%d", (int)done, (int)total);
    text(F20, 150, 66, 1110, 0, DIM, str(plan, "step")[0] ? str(plan, "step") : done >= total ? "All done" : "");
  } else text(F20, 20, 66, 1240, 0, FAINT, busy ? "No plan yet" : "No task is running");
  bar(20, 98, 1240, 8, total > 0 ? done / total : 0, ACCENT);

  json_t *wr = json_object_get(d, "write"), *rd = json_object_get(d, "read"), *cx = json_object_get(d, "context");
  double now = num(wr, "now") > 0 ? num(wr, "now") : num(wr, "last");
  if (now > 0) snprintf(a, sizeof a, "%.0f tok/s", now); else strcpy(a, "–");
  if (num(wr, "max") > 0) snprintf(c, sizeof c, "avg %.0f · max %.0f", num(wr, "avg"), num(wr, "max")); else strcpy(c, "after the first step");
  tile(20, "Writing speed", a, c);
  chart(json_object_get(wr, "line"), 270, 160, 140, 54, 0);
  if (num(rd, "last") > 0) snprintf(a, sizeof a, "%.0f tok/s", num(rd, "last")); else strcpy(a, "–");
  if (num(rd, "max") > 0) snprintf(c, sizeof c, "avg %.0f · max %.0f", num(rd, "avg"), num(rd, "max")); else strcpy(c, "after the first long read");
  tile(437, "Reading speed", a, c);
  double size = num(cx, "size"), share = size > 0 ? num(cx, "used") / size : 0;
  char ka[16], kb[16];
  snprintf(a, sizeof a, "%s of %s", kilo(num(cx, "used"), ka, sizeof ka), kilo(size, kb, sizeof kb));
  snprintf(c, sizeof c, "%.0f%% used", share * 100);
  tile(855, "Context", a, c);
  bar(1000, 204, 244, 10, share, share > 0.9 ? YELLOW : ACCENT);

  json_t *gpus = json_object_get(d, "gpus");
  int n = (int)json_array_size(gpus);
  int y = 242;
  if (n > 0) {
    int each = (1240 - 12 * (n - 1)) / n;
    for (int i = 0; i < n; i++) {
      json_t *g = json_array_get(gpus, i);
      int x = 20 + i * (each + 12), in = each - 28;
      panel(x, y, each, 222);
      int nw = text(F26, x + 14, y + 8, in, 0, TEXT, str(g, "name"));
      text(F16, x + 30 + nw, y + 17, in - nw - 16, 2, FAINT, str(g, "part"));
      text(F20, x + 14, y + 42, in, 0, ACCENT, str(g, "doing"));
      text(F20, x + 14, y + 72, 110, 0, DIM, "Load");
      textf(F20, x + 124, y + 72, 90, 0, TEXT, "%.0f%%", num(g, "util"));
      chart(json_object_get(g, "line"), x + 214, y + 72, each - 228, 24, 100);
      text(F20, x + 14, y + 102, 110, 0, DIM, "Memory");
      int mw = textf(F20, x + 124, y + 102, in - 110, 0, TEXT, "%.1f of %.0f GB", num(g, "used") / 1024, num(g, "total") / 1024);
      double all = num(g, "total"), model = num(g, "model");
      int bx = x + 140 + mw, bw = each - 154 - mw;
      if (each > 400 && all > 0) { // the model bright, everything else grey
        bar(bx, y + 110, bw, 10, num(g, "used") / all, model > 0 ? FAINT : ACCENT);
        if (model > 0) fill(bx, y + 110, (int)(bw * (model / all > 1 ? 1 : model / all)), 10, ACCENT);
      }
      if (each > 400 && model > 0) textf(F16, x + 300, y + 136, each - 314, 2, FAINT, "%.1f GB model · %.1f GB else", model / 1024, (num(g, "used") - model) / 1024);
      text(F20, x + 14, y + 132, 110, 0, DIM, "Heat");
      textf(F20, x + 124, y + 132, in - 110, 0, num(g, "temp") >= 85 ? YELLOW : TEXT, "%.0f °C", num(g, "temp"));
      text(F20, x + 14, y + 162, 110, 0, DIM, "Power");
      if (num(g, "watts") > 0) textf(F20, x + 124, y + 162, in - 110, 0, TEXT, num(g, "limit") > 0 ? "%.0f of %.0f W" : "%.0f W", num(g, "watts"), num(g, "limit"));
      text(F20, x + 14, y + 190, 110, 0, DIM, "To card");
      text(F20, x + 124, y + 190, in - 110, 0, TEXT, rate(num(g, "toCard"), b, sizeof b));
    }
    y += 234;
  }
  json_t *cpu = json_object_get(d, "cpu");
  if (json_is_object(cpu)) {
    int h = n > 0 ? 126 : 220;
    panel(20, y, 1240, h);
    int nw = text(F26, 34, y + 6, 300, 0, TEXT, "Processor");
    textf(F20, 34 + nw + 20, y + 12, 200, 0, TEXT, "%.0f%%", num(cpu, "pct"));
    if (num(cpu, "temp") > 0) textf(F20, 34 + nw + 90, y + 12, 200, 0, num(cpu, "temp") >= 90 ? YELLOW : TEXT, "%.0f °C", num(cpu, "temp"));
    json_t *cores = json_object_get(cpu, "cores");
    int k = (int)json_array_size(cores);
    for (int i = 0; i < k; i++) {
      int x1 = 34 + 1212 * i / k, x2 = 34 + 1212 * (i + 1) / k - 3, room = h - 56;
      double v = json_number_value(json_array_get(cores, i)) / 100;
      fill(x1, y + 44, x2 - x1, room, BG);
      int on = (int)(room * (v > 1 ? 1 : v));
      fill(x1, y + 44 + room - on, x2 - x1, on, v >= 0.9 ? YELLOW : ACCENT);
    }
    y += h + 12;
  } else if (n == 0) text(F26, 20, y + 60, 1240, 1, FAINT, node[0] ? "The model runs on another PC; only the PC QWS runs on can show its hardware." : "Hardware figures appear in a moment.");
  json_t *mem = json_object_get(d, "memory"), *disk = json_object_get(d, "disk");
  if (json_is_object(mem) && y < 660) {
    panel(20, y, 1240, 52);
    text(F20, 34, y + 13, 90, 0, DIM, "Memory");
    textf(F20, 124, y + 13, 180, 0, TEXT, "%.1f of %.0f GB", num(mem, "used"), num(mem, "total"));
    bar(310, y + 21, 300, 10, num(mem, "total") > 0 ? num(mem, "used") / num(mem, "total") : 0, ACCENT);
    if (json_is_object(disk)) {
      char r1[32], r2[32];
      textf(F20, 660, y + 13, 580, 2, DIM, "Disk read %s · write %s", rate(num(disk, "read"), r1, sizeof r1), rate(num(disk, "write"), r2, sizeof r2));
    }
  }
}
// ---------- the Progress page: a picture of the work, and the plan ----------
#define PAGES 5
static int page = 0;            // 0 the monitor, 1 progress, 2 the chat, 3 the menu, 4 all PCs
static int back = 0;            // how many pictures before the newest one
static SDL_Texture *picTex;
static int picW, picH;
static void takePicture(void) { // with `lock` held
  if (!S.pic) return;
  SDL_Surface *im = IMG_Load_RW(SDL_RWFromConstMem(S.pic, (int)S.picLen), 1);
  free(S.pic);
  S.pic = NULL;
  if (!im) return;
  if (picTex) SDL_DestroyTexture(picTex);
  picTex = SDL_CreateTextureFromSurface(R, im);
  picW = im->w;
  picH = im->h;
  SDL_FreeSurface(im);
}
// Text over several lines, cut at words. Returns the height; draws nothing when `show` is false.
static bool cut; // did the last call leave something out?
static size_t fitLine(int font, const char *t, int max, char line[220], size_t *skip) { // the next line, and how far it goes
  size_t all = 0, end = 0, fit = 0;
  while (t[all] && t[all] != '\n') {
    size_t k = all + 1;
    while (((unsigned char)t[k] & 0xC0) == 0x80) k++;
    if (k >= 220) break;
    all = k;
  }
  memcpy(line, t, all);
  line[all] = 0;
  int w = 0, count = 0;
  if (all && !TTF_MeasureUTF8(fonts[font], line, max, &w, &count)) while (count-- > 0 && end < all) do end++; while (((unsigned char)t[end] & 0xC0) == 0x80);
  // It counts shapes, and some letters are drawn as two: shorter until the row really fits.
  for (line[end] = 0; end > 1 && !TTF_SizeUTF8(fonts[font], line, &w, NULL) && w > max; line[end] = 0) do end--; while (((unsigned char)t[end] & 0xC0) == 0x80);
  for (size_t k = end; k > 0 && !fit; k--) if (t[k] == ' ' || !t[k] || t[k] == '\n') fit = k; // at a space
  if (!fit || !t[end] || t[end] == '\n') fit = end;
  memcpy(line, t, fit);
  line[fit] = 0;
  size_t to = fit;
  if (fit || t[0] == '\n') { if (t[to] == '\n') to++; else while (t[to] == ' ') to++; }
  *skip = to;
  return fit;
}
static int wrapped(int font, int x, int y, int max, int lines, Color c, const char *t, bool show) {
  int step = TTF_FontLineSkip(fonts[font]), n = 0;
  cut = false;
  while (*t && n < lines) {
    char line[220];
    size_t skip, fit = fitLine(font, t, max, line, &skip);
    if (!skip) break; // not even one character fits
    bool more = n == lines - 1 && t[fit] && strspn(t + fit, " \n") < strlen(t + fit);
    if (more && fit < sizeof line - 4) strcat(line, "…");
    if (show) text(font, x, y + n * step, max, 0, c, line);
    t += skip;
    n++;
  }
  cut = strspn(t, " \n") < strlen(t);
  return n * step;
}
static void drawProgress(json_t *d) {
  json_t *pics = json_object_get(d, "pictures"), *plan = json_object_get(d, "plan"), *steps = json_object_get(plan, "steps");
  int n = (int)json_array_size(pics), total = (int)json_array_size(steps);
  if (back >= n) back = n ? n - 1 : 0;
  fill(20, 24, 14, 14, json_is_true(json_object_get(d, "busy")) ? GREEN : FAINT);
  int w = text(F26, 46, 14, 300, 0, TEXT, str(d, "label"));
  text(F20, 64 + w, 19, 900 - w, 0, DIM, str(d, "activity"));
  text(F20, 960, 19, 300, 2, DIM, str(d, "pc"));
  int pw = total ? 820 : 1240;
  panel(20, 60, pw, 590);
  if (n) {
    json_t *p = json_array_get(pics, n - 1 - back);
    SDL_LockMutex(lock);
    snprintf(S.wanted, sizeof S.wanted, "%s", str(p, "name"));
    bool have = !strcmp(S.wanted, S.have), gone = have && S.gone;
    takePicture();
    SDL_UnlockMutex(lock);
    if (picTex && !gone) {
      double by = (double)(pw - 20) / picW, byH = 530.0 / picH;
      if (byH < by) by = byH;
      SDL_Rect q = { 20 + (pw - (int)(picW * by)) / 2, 70 + (530 - (int)(picH * by)) / 2, (int)(picW * by), (int)(picH * by) };
      SDL_SetTextureColorMod(picTex, have ? 255 : 90, have ? 255 : 90, have ? 255 : 90);
      SDL_RenderCopy(R, picTex, NULL, &q);
    }
    if (!have || gone) text(F20, 20, 310, pw, 1, DIM, gone ? "This picture can't be shown." : "Fetching the picture…");
    textf(F20, 34, 612, pw - 190, 0, TEXT, "%s · %s", str(p, "label"), str(p, "at"));
    textf(F16, 20 + pw - 170, 616, 156, 2, FAINT, back ? "%d of %d" : "%d of %d, newest", n - back, n);
  } else {
    text(F26, 20, 290, pw, 1, DIM, "No pictures yet");
    text(F20, 20, 334, pw, 1, FAINT, "Test photos and other pictures of the task appear here.");
  }
  if (!total) return;
  panel(852, 60, 408, 590);
  textf(F26, 868, 70, 376, 0, TEXT, "Plan %d of %d", (int)num(plan, "done"), total);
  for (int i = 0; i < total; i++) { // one block for each step
    int x1 = 868 + 376 * i / total, x2 = 868 + 376 * (i + 1) / total - 3;
    int st = (int)num(json_array_get(steps, i), "state");
    fill(x1, 110, x2 - x1, 10, st == 2 ? GREEN : st == 1 ? ACCENT : LINE);
  }
  int first = 0, now = -1;
  for (int i = 0; i < total; i++) if (now < 0 && num(json_array_get(steps, i), "state") < 2) now = i;
  if (total > 7 && now > 3) first = now - 3 > total - 7 ? total - 7 : now - 3;
  for (int i = first, y = 136; i < total && y < 610; i++) {
    json_t *t = json_array_get(steps, i);
    int st = (int)num(t, "state");
    Color c = st == 2 ? FAINT : st == 1 ? TEXT : DIM;
    int h = wrapped(F20, 900, y, 346, 3, c, str(t, "text"), y + 72 < 646);
    fill(870, y + 7, 14, 14, st == 2 ? GREEN : st == 1 ? ACCENT : LINE);
    y += h + 12;
  }
}

// ---------- the chat page ----------
// The chat is broken into lines once, when it changes; only the lines on screen are drawn.
typedef struct { int y; Uint8 font, kind; bool last; char *t; } Line; // kind: 0 user, 1 Qwen, 2 step, 3 note, 4 error
#define MAX_LINES 12000
#define CHAT_TOP 56
static Line *lines;
static int nLines, chatH;
static double up;              // how far above the end, in pixels
static char chatId[64], chatTitle[130];
static char draft[2048];       // what the user is writing
static char mid[20];           // its number, the same when it is sent again
static bool sending, chatSeen;
static size_t fitting(int font, const char *t, int max) { // how many bytes of t fit on one line
  size_t line = strcspn(t, "\n"), end = 0, word = 0;
  char buf[400];
  while (end < line) {
    size_t k = end + 1;
    while (((unsigned char)t[k] & 0xC0) == 0x80) k++;
    if (k >= sizeof buf) break;
    if (t[end] == ' ') word = end;
    end = k;
    if (end == line || t[end] == ' ' || end % 12 == 0) { // measured at words, and now and then in long ones
      memcpy(buf, t, end);
      buf[end] = 0;
      int w;
      TTF_SizeUTF8(fonts[font], buf, &w, NULL);
      if (w > max) {
        if (word) return word;
        while (end > 1 && w > max) { // one long word: back to what fits
          do end--; while (((unsigned char)t[end] & 0xC0) == 0x80);
          buf[end] = 0;
          TTF_SizeUTF8(fonts[font], buf, &w, NULL);
        }
        return end;
      }
    }
  }
  return end;
}
static void addLine(const char *t, size_t n, int font, int kind, int *y) {
  if (nLines >= MAX_LINES) return;
  Line *l = &lines[nLines];
  l->t = malloc(n + 1);
  if (!l->t) return;
  memcpy(l->t, t, n);
  l->t[n] = 0;
  l->font = font;
  l->kind = kind;
  l->last = false;
  l->y = *y;
  *y += kind == 2 ? 26 : TTF_FontLineSkip(fonts[font]);
  nLines++;
}
static void layChat(json_t *chat) { // takes chat
  if (!lines && !(lines = calloc(MAX_LINES, sizeof *lines))) { json_decref(chat); return; }
  for (int i = 0; i < nLines; i++) free(lines[i].t);
  nLines = 0;
  if (strcmp(chatId, str(chat, "id"))) up = 0; // another chat: at its end
  snprintf(chatId, sizeof chatId, "%s", str(chat, "id"));
  snprintf(chatTitle, sizeof chatTitle, "%s", str(chat, "title"));
  int y = 0, before = chatH;
  json_t *list = json_object_get(chat, "entries");
  for (size_t i = 0; i < json_array_size(list); i++) {
    json_t *e = json_array_get(list, i);
    const char *w = str(e, "w"), *t = str(e, "t");
    int kind = !strcmp(w, "user") ? 0 : !strcmp(w, "qwen") ? 1 : !strcmp(w, "step") ? 2 : !strcmp(w, "error") ? 4 : 3;
    if (kind == 2) { // "state, text, tab, result"
      char row[260];
      snprintf(row, sizeof row, "%d%.170s\t%.60s", (int)num(e, "s"), t, str(e, "m"));
      addLine(row, strlen(row), F16, 2, &y);
      continue;
    }
    int font = kind == 3 ? F16 : F20;
    y += kind == 0 ? 22 : 10;
    while (*t && nLines < MAX_LINES) {
      size_t n = fitting(font, t, kind == 0 ? 860 : 1180);
      if (!n && *t != '\n') break;
      addLine(t, n, font, kind, &y);
      t += n;
      if (*t == '\n') t++; else while (*t == ' ') t++;
    }
    if (nLines) lines[nLines - 1].last = true;
    y += kind == 0 ? 14 : 8;
  }
  chatH = y;
  if (up > 0 && before) up += chatH - before; // what is being read stays where it is
  if (up < 0) up = 0;
  chatSeen = true;
  json_decref(chat);
}
static bool mayChat, mayWrite;
static int chatBottom(void) { return mayWrite ? 628 : 680; }
static void scrollChat(double by) {
  int most = chatH - (chatBottom() - CHAT_TOP);
  up += by;
  if (up > most) up = most;
  if (up < 0) up = 0;
  SDL_LockMutex(lock);
  S.dirty = true;
  SDL_UnlockMutex(lock);
}
// The chat that is open in QWS, from the menu's list.
static json_t *menuNow;
static bool fromSeen(void) { return !memcmp(S.dataFrom, seenPc, 32); } // `lock` is held: what came belongs to what is on screen
static const char *chatIdNow(void) {
  json_t *chats = json_object_get(menuNow, "chats");
  for (size_t i = 0; i < json_array_size(chats); i++) if (json_is_true(json_object_get(json_array_get(chats, i), "open"))) return str(json_array_get(chats, i), "id");
  return "";
}
static void drawChat(json_t *d) {
  mayChat = json_is_true(json_object_get(d, "mayChat"));
  mayWrite = mayChat && json_is_true(json_object_get(d, "mayWrite"));
  SDL_LockMutex(lock);
  json_t *fresh = fromSeen() ? S.chat : NULL;
  if (fresh) S.chat = NULL;
  int sent = S.sent;
  char said[160];
  strcpy(said, S.said);
  SDL_UnlockMutex(lock);
  if (fresh) layChat(fresh);
  if (sending && sent) {
    sending = false;
    if (sent == 1) { draft[0] = mid[0] = 0; up = 0; }
  }
  if (!mayChat) {
    text(F26, 20, 290, W - 40, 1, DIM, "This Switch may not show the chat.");
    text(F20, 20, 334, W - 40, 1, FAINT, "On the PC: QWS → Settings → Remote sessions → tick \"chat\" for this Switch.");
    return;
  }
  int bottom = chatBottom();
  if (!chatSeen || !nLines) text(F20, 20, 320, W - 40, 1, DIM, chatSeen ? "Nothing was written here yet." : "Fetching the chat…");
  // y of the chat on screen: its end is at `bottom`, unless it is shorter than the page
  int room = bottom - CHAT_TOP, top = chatH <= room ? CHAT_TOP : bottom - chatH + (int)up;
  SDL_Rect clip = { 0, CHAT_TOP, W, room };
  SDL_RenderSetClipRect(R, &clip);
  for (int i = 0; i < nLines; i++) {
    Line *l = &lines[i];
    int y = top + l->y, h = l->kind == 2 ? 26 : TTF_FontLineSkip(fonts[l->font]);
    if (y > bottom) break;
    if (y + h + 16 < CHAT_TOP) continue;
    if (l->kind == 0) {
      bool first = !i || lines[i - 1].kind != 0 || lines[i - 1].last;
      fill(340, y - (first ? 8 : 0), 920, h + (first ? 8 : 0) + (l->last ? 8 : 0), LINE);
      text(l->font, 360, y, 880, 0, TEXT, l->t);
    } else if (l->kind == 2) {
      char row[260];
      strcpy(row, l->t);
      char *m = strchr(row, '\t');
      if (m) *m++ = 0;
      fill(24, y + 8, 9, 9, row[0] == '1' ? GREEN : row[0] == '2' ? RED : ACCENT);
      text(F16, 44, y + 2, 920, 0, DIM, row + 1);
      text(F16, 980, y + 2, 280, 2, FAINT, m);
    } else text(l->font, l->kind == 3 ? 44 : 20, y, 1230, 0, l->kind == 4 ? RED : l->kind == 3 ? FAINT : TEXT, l->t);
  }
  SDL_RenderSetClipRect(R, NULL);
  fill(0, 0, W, CHAT_TOP - 4, BG);
  fill(20, 20, 14, 14, json_is_true(json_object_get(d, "busy")) ? GREEN : FAINT);
  int w = text(F26, 46, 10, 700, 0, TEXT, chatTitle[0] ? chatTitle : "Chat");
  text(F20, 64 + w, 15, 1196 - w, 2, DIM, str(d, "activity")[0] ? str(d, "activity") : str(d, "label"));
  if (chatH > room) { // where in the chat
    int bar = room * room / chatH, at = (int)((chatH - room - up) / (chatH - room) * (room - (bar < 30 ? 30 : bar)));
    fill(W - 8, CHAT_TOP + at, 4, bar < 30 ? 30 : bar, FAINT);
  }
  if (!mayWrite) return;
  fill(20, 636, 1240, 44, draft[0] ? ACCENT : LINE);
  fill(21, 637, 1238, 42, PANEL);
  if (sending) text(F20, 36, 646, 1200, 0, DIM, "Sending…");
  else if (draft[0]) { // its end, where one is typing
    const char *t = draft;
    int tw;
    for (;;) {
      TTF_SizeUTF8(fonts[F20], t, &tw, NULL);
      if (tw <= 1180) break;
      for (int k = 0; k < 4 && *t; k++) do t++; while (((unsigned char)*t & 0xC0) == 0x80);
    }
    tw = text(F20, 36, 646, 1200, 0, TEXT, t);
    fill(40 + tw, 644, 2, 28, ACCENT);
  } else text(F20, 36, 646, 1200, 0, FAINT, json_is_true(json_object_get(d, "busy")) ? "Write to Qwen: it reads it at its next step" : "Write to Qwen");
  if (said[0] && !sending) text(F16, 20, 610, 1240, 2, YELLOW, said);
}
static void sendDraft(void) {
  size_t n = strspn(draft, " \n");
  if (sending || !mayWrite || !chatSeen || !draft[n]) return;
  if (!mid[0]) { u8x b[8]; randomBytes(b, 8); toHex(mid, b, 8); }
  SDL_LockMutex(lock);
  S.sent = queueUp(&S.message, json_pack("{s:s, s:s, s:s, s:s}", "do", "message", "id", chatId, "mid", mid, "text", draft)) ? 0 : 2;
  S.said[0] = 0;
  S.dirty = true;
  SDL_UnlockMutex(lock);
  sending = true;
}
// Typing on a real keyboard: one character, or '\b' (back), '\n' (send), 27 (throw away).
static void typed(const char *c) {
  if (page != 2 || !mayWrite || sending) return;
  size_t n = strlen(draft);
  if (*c == '\n') { sendDraft(); return; }
  mid[0] = 0; // other words are another message
  if (*c == 27) draft[0] = 0;
  else if (*c == '\b') { if (n) { do n--; while (n && ((unsigned char)draft[n] & 0xC0) == 0x80); draft[n] = 0; } }
  else if (n + strlen(c) < sizeof draft - 1) strcat(draft, c);
  SDL_LockMutex(lock);
  S.said[0] = 0;
  S.dirty = true;
  SDL_UnlockMutex(lock);
}

// ---------- the menu page: this chat, the chats, projects, and the PCs ----------
typedef enum { HEAD, STOP, NEWCHAT, CHAT, NEWPROJECT, PROJECT, PC, NEWPC } What;
typedef struct { What what; char id[64], t[130], side[64]; bool on; int n; } Row;
#define MAX_ROWS 64
static Row rows[MAX_ROWS];
static int nRowsM, at = 1, firstRow;
static char newName[260]; // a new project: its name is there, the place is asked for
static bool mayControl, menuBusy;
static json_t *menuNow;
static Row *row(What what, const char *t, const char *side) {
  Row *r = &rows[nRowsM < MAX_ROWS - 1 ? nRowsM++ : nRowsM];
  memset(r, 0, sizeof *r);
  r->what = what;
  snprintf(r->t, sizeof r->t, "%s", t);
  snprintf(r->side, sizeof r->side, "%s", side);
  return r;
}
static bool can(int i) { return i >= 0 && i < nRowsM && rows[i].what != HEAD; }
static void step(int by) { int i = at; do i += by; while (i >= 0 && i < nRowsM && !can(i)); if (can(i)) at = i; }
static bool menuTurned = true; // the lists are others because the user did something
static Uint32 menuHold;        // until then a press was meant for a row that is gone
static int touched;
static void buildMenu(json_t *d) {
  Row keep = !menuTurned && can(at) ? rows[at] : (Row){ 0 };
  if (menuTurned) at = 0;
  menuTurned = false;
  bool found = keep.what == HEAD;
  nRowsM = 0;
  if (newName[0]) {
    char t[300];
    snprintf(t, sizeof t, "New project \"%.60s\": where?", newName);
    row(HEAD, t, "");
    row(NEWPROJECT, "Only on this PC", "")->n = 1;
    row(NEWPROJECT, "Here and on GitHub, private", "asks once more")->n = 2;
    row(NEWPROJECT, "Here and on GitHub, public", "asks once more")->n = 3;
    row(NEWPROJECT, "Not now", "")->n = 4;
  } else {
    if (mayControl) {
      json_t *chats = json_object_get(menuNow, "chats"), *pros = json_object_get(menuNow, "projects");
      char t[160];
      snprintf(t, sizeof t, "Chats%s%.60s", str(menuNow, "project")[0] ? " in " : "", str(menuNow, "project"));
      row(HEAD, t, "");
      if (menuBusy) row(STOP, "Stop Qwen", "");
      row(NEWCHAT, "New chat", "");
      for (size_t i = 0; i < json_array_size(chats) && i < 20; i++) {
        json_t *c = json_array_get(chats, i);
        Row *r = row(CHAT, str(c, "title"), json_is_true(json_object_get(c, "busy")) ? "working" : str(c, "when"));
        snprintf(r->id, sizeof r->id, "%s", str(c, "id"));
        r->on = json_is_true(json_object_get(c, "open"));
      }
      row(HEAD, "Projects", "");
      row(NEWPROJECT, "New project…", "");
      for (size_t i = 0; i < json_array_size(pros) && i < 12; i++) {
        json_t *c = json_array_get(pros, i);
        Row *r = row(PROJECT, str(c, "name"), str(c, "in"));
        snprintf(r->id, sizeof r->id, "%s", str(c, "id"));
        r->on = json_is_true(json_object_get(c, "open"));
      }
    } else {
      row(HEAD, "This Switch may not steer QWS", "");
      row(HEAD, "On the PC: QWS → Settings → Remote sessions → tick \"steers\"", "");
    }
    row(HEAD, "PCs", "");
    SDL_LockMutex(lock);
    for (int i = 0; i < nKnown; i++) {
      Row *r = row(PC, known[i].name, known[i].away[0] ? "also over Tailscale" : "");
      r->n = i;
      r->on = i == cur;
    }
    SDL_UnlockMutex(lock);
    row(NEWPC, "Another PC…", "");
  }
  (void)d;
  for (int i = 0; keep.what != HEAD && i < nRowsM; i++) if (rows[i].what == keep.what && rows[i].n == keep.n && !strcmp(rows[i].id, keep.id)) { at = i; found = true; break; } // the lists move, the choice does not
  if (!found) { at = 0; touched = -1; menuHold = SDL_GetTicks() + 1200; }
  if (!can(at)) { at = 0; while (at < nRowsM && !can(at)) at++; }
}
#define ROW_H 42
#define MENU_TOP 60
#define MENU_ROWS 14
static void drawMenu(json_t *d) {
  mayControl = json_is_true(json_object_get(d, "mayControl"));
  menuBusy = json_is_true(json_object_get(d, "busy"));
  SDL_LockMutex(lock);
  if (S.menu && fromSeen()) { json_decref(menuNow); menuNow = S.menu; S.menu = NULL; }
  char done[160];
  strcpy(done, S.done);
  bool bad = S.doneBad;
  SDL_UnlockMutex(lock);
  buildMenu(d);
  fill(20, 20, 14, 14, menuBusy ? GREEN : FAINT);
  text(F26, 46, 10, 500, 0, TEXT, "Menu");
  text(F20, 560, 15, 700, 2, done[0] ? bad ? YELLOW : GREEN : DIM, done[0] ? done : str(d, "pc"));
  if (at < firstRow + 1) firstRow = at > 0 ? at - 1 : 0; // its heading stays in sight
  if (at >= firstRow + MENU_ROWS) firstRow = at - MENU_ROWS + 1;
  if (firstRow > nRowsM - MENU_ROWS) firstRow = nRowsM > MENU_ROWS ? nRowsM - MENU_ROWS : 0;
  for (int i = firstRow; i < nRowsM && i < firstRow + MENU_ROWS; i++) {
    Row *r = &rows[i];
    int y = MENU_TOP + (i - firstRow) * ROW_H;
    if (r->what == HEAD) { text(F20, 20, y + 12, 1240, 0, FAINT, r->t); continue; }
    fill(20, y, 1240, ROW_H - 4, i == at ? ACCENT : PANEL);
    if (r->on) fill(28, y + 13, 12, 12, GREEN);
    text(F20, 52, y + 7, 900, 0, r->what == STOP ? i == at ? TEXT : RED : TEXT, r->t);
    text(F16, 960, y + 10, 290, 2, i == at ? TEXT : FAINT, r->side);
  }
  if (firstRow + MENU_ROWS < nRowsM) text(F16, 20, H - 50, 1240, 1, FAINT, "more below");
}
// ---------- all PCs ----------
static json_t *allNow;
static void drawAll(json_t *d) {
  SDL_LockMutex(lock);
  if (S.all && fromSeen()) { json_decref(allNow); allNow = S.all; S.all = NULL; }
  bool old = S.allOld;
  SDL_UnlockMutex(lock);
  json_t *l = json_object_get(allNow, "pcs");
  int n = (int)json_array_size(l), max = 5;
  fill(20, 20, 14, 14, json_is_true(json_object_get(d, "busy")) ? GREEN : FAINT);
  text(F26, 46, 10, 500, 0, TEXT, "All PCs");
  text(F20, 560, 15, 700, 2, DIM, str(d, "pc"));
  if (!n) text(F26, 20, 300, W - 40, 1, DIM, old ? "QWS on this PC is older than 0.90. Update it there." : "Looking…");
  for (int i = 0; i < n && i < max; i++) {
    json_t *p = json_array_get(l, i), *g = json_object_get(p, "gpus"), *cpu = json_object_get(p, "cpu");
    bool on = json_is_true(json_object_get(p, "on")), waits = on && json_is_true(json_object_get(p, "waiting")), busy = on && json_is_true(json_object_get(p, "busy"));
    int y = 56 + i * 122, x = 560;
    panel(20, y, 1240, 114);
    if (waits) fill(20, y, 6, 114, YELLOW);
    fill(42, y + 20, 12, 12, !on ? RED : waits ? YELLOW : busy ? GREEN : FAINT);
    text(F26, 66, y + 8, 460, 0, on ? TEXT : DIM, str(p, "name"));
    char c[240];
    const char *pr = str(p, "project"), *t = str(p, "title");
    snprintf(c, sizeof c, "%.80s%s%.120s", pr, pr[0] && t[0] ? " · " : "", t);
    text(F16, 66, y + 46, 470, 0, DIM, on ? c : "Not there");
    text(F16, 66, y + 74, 470, 0, waits ? YELLOW : FAINT, !on ? "" : waits ? "Waiting for your answer" : busy ? str(p, "label") : "Nothing running");
    int rows2 = (int)json_array_size(g) > 2 ? 2 : (int)json_array_size(g);
    for (int k = 0; on && k <= rows2; k++) {
      json_t *q = k < rows2 ? json_array_get(g, k) : cpu;
      if (!json_is_object(q)) continue;
      double share = num(q, k < rows2 ? "util" : "pct"), heat = num(q, "temp");
      int yy = y + 12 + k * 32;
      text(F16, x, yy, 170, 0, DIM, k < rows2 ? str(q, "name") : "Processor");
      bar(x + 180, yy + 9, 330, 8, share / 100, share >= 90 ? YELLOW : ACCENT);
      if (heat > 0) textf(F16, x + 520, yy, 160, 2, DIM, "%.0f%% · %.0f °C", share, heat); else textf(F16, x + 520, yy, 160, 2, DIM, "%.0f%%", share);
    }
  }
  if (n > max) textf(F16, 20, H - 50, 1240, 1, FAINT, "and %d more", n - max);
}
static bool typeAnswer(const char *title, const char *header, const char *start, char *out, size_t n, int max);
static void order(const char *op, const char *id, const char *name, const char *github) {
  SDL_LockMutex(lock);
  S.doneBad = !queueUp(&S.order, json_pack("{s:s, s:s, s:s, s:s, s:s}", "do", "control", "op", op, "id", id, "name", name, "github", github));
  strcpy(S.done, S.doneBad ? "Not sent: the PC is not there." : "One moment…");
  S.dirty = true;
  SDL_UnlockMutex(lock);
}
static void pickMenu(void) {
  if (!can(at) || menuTurned || (int)(SDL_GetTicks() - menuHold) < 0) return;
  Row r = rows[at];
  if (r.what == STOP) order("stop", chatIdNow(), "", "");
  else if (r.what == NEWCHAT) order("newchat", "", "", "");
  else if (r.what == CHAT) order("openchat", r.id, "", "");
  else if (r.what == PROJECT) order("openproject", r.id, "", "");
  else if (r.what == NEWPROJECT && !newName[0]) {
    char out[260] = "";
    if (typeAnswer("It becomes a folder in \"QWS Projects\" on the PC.", "Name of the new project", "", out, sizeof out, 60)) { snprintf(newName, sizeof newName, "%s", out); menuTurned = true; }
  } else if (r.what == NEWPROJECT) {
    if (r.n < 4) order("newproject", "", newName, r.n == 2 ? "private" : r.n == 3 ? "public" : "");
    newName[0] = 0;
    menuTurned = true;
  } else {
    SDL_LockMutex(lock);
    if (r.what == NEWPC || r.n != cur) { S.pcWanted = r.what == NEWPC ? -2 : r.n; S.again = true; }
    S.done[0] = 0;
    SDL_UnlockMutex(lock);
    json_decref(menuNow);
    menuNow = NULL;
  }
}

// ---------- a question ----------
static char askId[48];          // the one on screen; answers are collected for it
static char hidden[48];         // put aside with B, or answered
static int askAt, choice, touched = -1; // which question of several, which row
static int pickAt; // of the PCs that were found
static char answers[4][1024];
static json_t *askShown;        // the one on screen, word for word: it goes back with the answer
static Uint32 sure;             // since when "Allow" of a risky step waits for a second press
static bool askCut;             // its title did not fit: no Allow
// The text of an approval, laid out once: every line of it, to turn the pages.
#define NEAR_END 600             // a press meant for "next page" does not allow
typedef struct { size_t from; int n; bool on; } Span; // on: it goes on from the one above
static char *askText;
static Span *askLine;
static int askLines, askTop, askPage = 1, askFont;
static int askSeen;             // the lines that were on screen, from the first without a gap
static Uint32 askEnd;           // since when its end was on screen, 0: not yet
static bool pages(void) { return askLines > askPage; }
static void moveAsk(int by) { // never past what was not on screen yet
  int last = askLines > askPage ? askLines - askPage : 0;
  if (last > askSeen) last = askSeen;
  askTop += by;
  if (askTop > last) askTop = last;
  if (askTop < 0) askTop = 0;
}
static void turnPage(int by) {
  moveAsk(by * (askPage > 2 ? askPage - 1 : 1)); // one line is seen twice
}
static int rowY[12], nRows;
static void askAddress(void);
static bool typeAnswer(const char *title, const char *header, const char *start, char *out, size_t n, int max);
static json_t *asking(json_t *d) {
  json_t *a = json_object_get(d, "ask");
  return json_is_object(a) && json_is_true(json_object_get(d, "mayAnswer")) && strcmp(hidden, str(a, "id")) ? a : NULL;
}
static void sendAnswer(json_t *value) { // takes value
  SDL_LockMutex(lock);
  bool on = queueUp(&S.reply, json_pack("{s:s, s:s, s:o, s:O}", "do", "answer", "id", askId, "value", value, "shown", askShown));
  snprintf(S.said, sizeof S.said, "%s", on ? "" : "Not sent: the PC is not there.");
  SDL_UnlockMutex(lock);
  snprintf(hidden, sizeof hidden, "%s", askId);
}
static int options(json_t *a) { // rows of the question on screen
  if (!strcmp(str(a, "kind"), "approval")) return str(a, "onPC")[0] || askCut ? 1 : 2;
  return (int)json_array_size(json_object_get(json_array_get(json_object_get(a, "questions"), askAt), "options")) + 2;
}
static const char *option(json_t *a, int i) {
  if (!strcmp(str(a, "kind"), "approval")) return i == 0 ? "Reject" : !askEnd ? "Next page (Allow comes at the end)" : !str(a, "warn")[0] ? "Allow" : sure ? "Press again to allow it all the same" : "Allow…";
  json_t *o = json_object_get(json_array_get(json_object_get(a, "questions"), askAt), "options");
  int n = (int)json_array_size(o);
  const char *t = json_string_value(json_array_get(o, i));
  return i < n ? (t ? t : "") : i == n ? "Write an answer…" : "Skip, let Qwen decide";
}
static void choose(json_t *a, int i) {
  if (i < 0 || i >= options(a)) return;
  if (!strcmp(str(a, "kind"), "approval")) {
    if (i == 1 && !askEnd) { turnPage(1); return; }
    if (i == 1 && SDL_GetTicks() - askEnd < NEAR_END) return;
    if (i == 1 && str(a, "warn")[0]) { // risky: a second press, not by the same touch
      if (!sure) { sure = SDL_GetTicks() | 1; return; }
      if (SDL_GetTicks() - sure < 500) return;
    }
    sendAnswer(json_boolean(i == 1));
    return;
  }
  json_t *qs = json_object_get(a, "questions"), *q = json_array_get(qs, askAt), *o = json_object_get(q, "options");
  int n = (int)json_array_size(o);
  if (i == n + 1) { sendAnswer(json_null()); return; }
  if (askAt >= 4) return;
  char entered[1024] = "";
  if (i == n && !typeAnswer(str(q, "text"), "Your answer", "", entered, sizeof entered, 240)) return;
  snprintf(answers[askAt], sizeof answers[askAt], "%s", i == n ? entered : option(a, i));
  choice = 0;
  if (++askAt < (int)json_array_size(qs) && askAt < 4) return;
  json_t *all = json_array();
  for (int k = 0; k < askAt; k++) json_array_append_new(all, json_string(answers[k]));
  sendAnswer(all);
}
static void layAsk(const char *t) {
  size_t size = strlen(t);
  free(askText);
  free(askLine);
  askText = malloc(size + 1);
  askLine = malloc((size + 1) * sizeof *askLine);
  askLines = 0;
  if (!askText || !askLine) { askCut = true; return; }
  memcpy(askText, t, size + 1);
  for (askFont = F20; ; askFont = F16) { // large while it fits on one page
    askLines = 0;
    for (const char *p = askText; *p;) {
      char line[220];
      size_t skip, n = fitLine(askFont, p, 1056, line, &skip);
      askLine[askLines++] = (Span){ (size_t)(p - askText), (int)n, p > askText && p[-1] != '\n' };
      if (askFont == F20 && askLines > 380 / TTF_FontLineSkip(fonts[F20])) break; // the smaller one, then
      if (!skip) { askCut = true; break; } // not even one character fits
      p += skip;
    }
    if (askFont == F16 || askLines <= 380 / TTF_FontLineSkip(fonts[F20])) break;
  }
}
static void drawAsk(json_t *a) {
  if (!askShown || !json_equal(askShown, a)) { // a new one, or the same number with other words: from the start
    json_decref(askShown);
    askShown = json_deep_copy(a);
    snprintf(askId, sizeof askId, "%s", str(a, "id"));
    askAt = 0;
    choice = !strcmp(str(a, "kind"), "approval") ? -1 : 0; // nothing is chosen for the user
    askTop = askSeen = 0;
    askEnd = 0;
    askCut = false;
    layAsk(str(a, "text"));
    touched = -1;
    sure = 0;
  }
  bool yesNo = !strcmp(str(a, "kind"), "approval");
  if (yesNo && !askCut) {
    wrapped(F26, 90, 0, 1100, 2, TEXT, str(a, "title"), false);
    askCut = cut;
  }
  panel(60, 40, 1160, 620);
  fill(60, 40, 1160, 4, YELLOW);
  text(F16, 90, 58, 1100, 0, YELLOW, yesNo ? "QWS asks for your approval" : str(a, "title"));
  int y = 86, rows = options(a), room = 640 - rows * 54;
  if (yesNo) {
    y += wrapped(F26, 90, y, 1100, 2, TEXT, str(a, "title"), true) + 8;
    const char *why = str(a, "onPC")[0] ? str(a, "onPC") : askCut ? "This does not fit on this screen. Decide on the PC." : str(a, "warn");
    if (why[0]) room -= 34;
    int h = TTF_FontLineSkip(fonts[askFont]);
    askPage = (room - y - 16) / h;
    if (askPage < 1) askPage = 1;
    turnPage(0);
    fill(90, y, 1100, room - y - 6, BG);
    for (int i = 0; i < askPage && askTop + i < askLines; i++) {
      char line[220];
      Span *l = &askLine[askTop + i];
      memcpy(line, askText + l->from, l->n);
      line[l->n] = 0;
      if (l->on) fill(104, y + 8 + i * h, 2, h - 4, ACCENT); // the line above goes on here
      text(askFont, l->on ? 116 : 102, y + 6 + i * h, 1064, 0, DIM, line);
    }
    if (askTop <= askSeen && askTop + askPage > askSeen) askSeen = askTop + askPage;
    if (pages()) {
      textf(F16, 760, 58, 430, 2, DIM, "Lines %d to %d of %d", askTop + 1, askTop + askPage < askLines ? askTop + askPage : askLines, askLines);
      int all = room - y - 10, bar = all * askPage / askLines;
      if (bar < 20) bar = 20;
      fill(1184, y + 2 + (all - bar) * askTop / (askLines - askPage), 4, bar, ACCENT);
    }
    if (!askEnd && askSeen >= askLines) { // Allow takes the place of "next page": it is chosen anew
      askEnd = SDL_GetTicks() | 1;
      choice = touched = -1;
      sure = 0;
    }
    if (why[0]) { wrapped(F20, 0, 0, 1100, 1, YELLOW, why, false); text(cut ? F16 : F20, 90, room + (cut ? 4 : 0), 1100, 0, YELLOW, why); }
  } else {
    json_t *qs = json_object_get(a, "questions");
    if (askAt >= (int)json_array_size(qs)) askAt = 0;
    if (json_array_size(qs) > 1) textf(F16, 90, 58, 1100, 2, FAINT, "%d of %d", askAt + 1, (int)json_array_size(qs));
    const char *t = str(json_array_get(qs, askAt), "text");
    int font = F26;
    for (; font > F16; font--) { wrapped(font, 0, 0, 1100, (room - y) / TTF_FontLineSkip(fonts[font]), TEXT, t, false); if (!cut) break; }
    wrapped(font, 90, y, 1100, (room - y) / TTF_FontLineSkip(fonts[font]), TEXT, t, true);
  }
  if (choice >= rows) choice = rows - 1;
  nRows = rows > 12 ? 12 : rows;
  for (int i = 0; i < nRows; i++) {
    rowY[i] = 640 - (rows - i) * 54;
    bool on = i == choice;
    fill(90, rowY[i], 1100, 46, on ? ACCENT : LINE);
    if (!on) fill(91, rowY[i] + 1, 1098, 44, BG);
    text(F20, 110, rowY[i] + 10, 1060, 0, TEXT, option(a, i));
  }
}
static void drawUpdate(int st, int pct, const char *note) {
  panel(240, 220, 800, 250);
  fill(240, 220, 800, 4, st == 4 ? YELLOW : ACCENT);
  text(F26, 270, 244, 740, 0, TEXT, st == 4 ? "The update did not work" : st == 3 ? "Updated. Starting anew…" : "Updating QWS Monitor");
  wrapped(F20, 270, 296, 740, 3, DIM, st == 1 ? "One moment…" : note, true);
  if (st == 2) { bar(270, 390, 740, 14, pct / 100.0, ACCENT); text(F16, 270, 420, 740, 0, FAINT, "Please leave the app open."); }
  if (st == 4) text(F16, 270, 420, 740, 0, FAINT, "Press any button to go on.");
}
static void logo(int y) {
  text(F38, 0, y, W, 1, TEXT, "QWS Monitor");
}
// Another PC is on screen: nothing of the one before may be used for it. A draft stays.
static void otherPc(void) {
  chatSeen = sending = false;
  nLines = 0;
  chatId[0] = mid[0] = hidden[0] = newName[0] = 0;
  json_decref(menuNow);
  json_decref(askShown);
  json_decref(allNow);
  menuNow = askShown = allNow = NULL;
  menuTurned = true;
}
static void draw(void) {
  SDL_LockMutex(lock);
  Screen s = S.screen;
  json_t *d = json_incref(S.data);
  if (memcmp(seenPc, S.dataFrom, 32)) { memcpy(seenPc, S.dataFrom, 32); otherPc(); }
  int chosen = pickAt;
  char pin[8], note[160], said[160];
  strcpy(pin, S.pin);
  strcpy(said, S.said);
  int up = S.update, upPct = S.updatePct;
  char upNote[160];
  strcpy(upNote, S.updateNote);
  strcpy(note, S.note);
  Pc pcs[MAX_PC];
  memcpy(pcs, S.pcs, sizeof pcs);
  int n = S.npcs;
  Uint32 age = SDL_GetTicks() - S.dataAt;
  SDL_UnlockMutex(lock);
  SDL_SetRenderDrawColor(R, BG.r, BG.g, BG.b, 255);
  SDL_RenderClear(R);
  bool live = (s == LIVE || s == LOST) && d, stale = s == LOST || age > 12000;
  json_t *a = live && !stale ? asking(d) : NULL;
  const char *keys = a ? pages() && !strcmp(str(a, "kind"), "approval") ? "Left / Right  Turn the pages      Up / Down  Choose      A  Confirm      B  Later" : "Up / Down  Choose      A  Confirm      B  Later" : page == 4 ? "L / R  Other pages      Another PC is opened in the menu      +  Close" : page == 3 ? "L / R  Other pages      Up / Down  Choose      A  Open      +  Close" : page == 2 ? (mayWrite ? "L / R  Other pages      Up / Down  Scroll      A  Write      +  Close" : "L / R  Other pages      Up / Down  Scroll      +  Close") : page ? "L / R  Other pages      Left / Right  Other pictures      X  Find again      +  Close" : "L / R  Other pages      X  Find again      +  Close";
  if (live && page == 4 && !stale) drawAll(d);
  else if (live && page == 3 && !stale) drawMenu(d);
  else if (live && page == 2 && !stale) drawChat(d);
  else if (live && page && !stale) drawProgress(d);
  else if (live) drawLive(d, stale);
  else if (s == PAIRING) {
    logo(90);
    textf(F26, 60, 190, W - 120, 1, DIM, "%s is asking whether this Switch may show the monitor.", note);
    textf(F72, 0, 270, W, 1, ACCENT, "%.3s %s", pin, strlen(pin) > 3 ? pin + 3 : "");
    text(F26, 60, 400, W - 120, 1, TEXT, "Is the same number shown in QWS? Then allow it there.");
  } else if (s == CONFIRMING) {
    logo(90);
    textf(F26, 60, 190, W - 120, 1, DIM, "%s says you allowed this Switch.", note);
    textf(F72, 0, 270, W, 1, ACCENT, "%.3s %s", pin, strlen(pin) > 3 ? pin + 3 : "");
    text(F26, 60, 400, W - 120, 1, TEXT, "Did QWS on your PC show this same number, and did you allow it there?");
    SDL_LockMutex(lock);
    bool replaces = S.replaces;
    if (!S.confirmAt) S.confirmAt = SDL_GetTicks() | 1;
    char gone[48] = "";
    if (replaces && leaves() >= 0) strcpy(gone, known[leaves()].name);
    SDL_UnlockMutex(lock);
    if (gone[0]) textf(F26, 60, 520, W - 120, 1, YELLOW, "This Switch remembers %d PCs. It will forget %s for this one.", MAX_KNOWN, gone);
    else if (replaces) text(F26, 60, 520, W - 120, 1, YELLOW, "This Switch does not know this PC yet. It is added to the others.");
    text(F26, 60, 460, W - 120, 1, GREEN, "−  Yes, the same number          B  No");
  } else if (s == CHOOSING) {
    logo(90);
    text(F26, 60, 180, W - 120, 1, DIM, note[0] ? "Not found yet. These answer here: choose one only if it is yours." : "Choose your PC.");
    for (int i = 0; i < n; i++) {
      panel(340, 240 + i * 66, 600, 56);
      if (i == chosen) fill(340, 240 + i * 66, 6, 56, ACCENT);
      text(F26, 360, 250 + i * 66, 380, 0, TEXT, pcs[i].name);
      text(F20, 740, 254 + i * 66, 180, 2, FAINT, pcs[i].ip);
    }
  } else if (s == REFUSED || s == LOST) {
    logo(90);
    text(F26, 60, 300, W - 120, 1, TEXT, note);
  } else {
    logo(90);
    if (note[0]) textf(F26, 60, 240, W - 120, 1, TEXT, "Looking for %s, at home and over Tailscale…", note);
    else text(F26, 60, 240, W - 120, 1, TEXT, "Looking for QWS on your network…");
    text(F20, 60, 330, W - 120, 1, DIM, "On the PC: QWS → Settings → Remote sessions → Show the monitor on other devices → Save.");
    text(F20, 60, 366, W - 120, 1, DIM, "If Windows asks, allow QWS on private networks. Both need to be on the same network.");
    text(F20, 60, 402, W - 120, 1, DIM, "Not found? Press Y and enter the address of the PC. Away from home: its Tailscale address, with Tailscale on here too.");
  }
  if (a) drawAsk(a);
  else if (live && json_is_object(json_object_get(d, "ask"))) {
    bool may = json_is_true(json_object_get(d, "mayAnswer"));
    text(F16, 760, H - 26, 500, 2, YELLOW, !may ? "QWS is asking something. Answer on the PC." : said[0] ? said : "QWS is asking something. A: show it");
  }
  else if (live && newer(str(d, "app"), myVersion())) textf(F16, 760, H - 26, 500, 2, ACCENT, "Version %s is there. −: update", str(d, "app"));
  if (up && live) drawUpdate(up, upPct, upNote);
  text(F16, 20, H - 26, 740, 0, FAINT, s == LIVE ? keys : s == CHOOSING ? "Up / Down  Choose      A  Open      X  Find again      Y  Enter an address      +  Close" : nKnown > 1 ? "Left / Right  Another PC      X  Find again      Y  Enter an address      +  Close" : "X  Find again      Y  Enter an address      +  Close");
  json_decref(d);
  SDL_RenderPresent(R);
}

// ---------- the app ----------
static void findAgain(void) { SDL_LockMutex(lock); S.again = true; S.pick = -1; SDL_UnlockMutex(lock); }
static void useAddress(const char *ip) {
  struct in_addr t;
  if (inet_pton(AF_INET, ip, &t) != 1) return;
  SDL_LockMutex(lock);
  snprintf(S.manual, sizeof S.manual, "%s", ip);
  S.again = true;
  SDL_UnlockMutex(lock);
}
// The keyboard on the screen. A USB keyboard types into it as well.
static bool typeAnswer(const char *title, const char *header, const char *start, char *out, size_t n, int max) {
#ifdef __SWITCH__
  SwkbdConfig k;
  if (R_FAILED(swkbdCreate(&k, 0))) return false;
  swkbdConfigMakePresetDefault(&k);
  swkbdConfigSetHeaderText(&k, header);
  swkbdConfigSetSubText(&k, title);
  swkbdConfigSetInitialText(&k, start);
  swkbdConfigSetStringLenMax(&k, max);
  if (max > 240) swkbdConfigSetReturnButtonFlag(&k, 1); // several lines
  bool ok = R_SUCCEEDED(swkbdShow(&k, out, n)) && out[0];
  swkbdClose(&k);
  return ok;
#else
  (void)title; (void)header; (void)start; (void)max;
  snprintf(out, n, "%s", getenv("QWS_MONITOR_TYPES") ? getenv("QWS_MONITOR_TYPES") : "typed");
  return true;
#endif
}
static void writeMessage(void) {
  char out[2048] = "";
  if (!mayWrite || sending || !typeAnswer("Qwen reads it in the chat that is open in QWS.", "Write to Qwen", draft, out, sizeof out, 500)) return;
  if (strcmp(draft, out)) mid[0] = 0;
  snprintf(draft, sizeof draft, "%s", out);
  sendDraft();
}
// The buttons, by the letters a PC uses for them in tests.
static void key(char k) {
  SDL_LockMutex(lock);
  if (S.screen == CHOOSING) {
    if (S.npcs && k == 'u') pickAt = (pickAt + S.npcs - 1) % S.npcs;
    if (S.npcs && k == 'd') pickAt = (pickAt + 1) % S.npcs;
    if (k == 'a' && pickAt < S.npcs) S.pick = pickAt;
    S.dirty = true;
  }
  if ((S.screen == FINDING || S.screen == CHOOSING || S.screen == LOST || S.screen == REFUSED) && (k == 'l' || k == 'r') && nKnown) { // another known PC, also while this one is not there
    int from = S.pcWanted >= 0 ? S.pcWanted : cur >= 0 ? cur : 0;
    S.pcWanted = (from + (k == 'r' ? 1 : nKnown - 1)) % nKnown;
    S.again = true;
    SDL_UnlockMutex(lock);
    return;
  }
  if (S.screen == CONFIRMING) {
    // A press meant for what was there before does not count, and it is another button than usual.
    if (k == 'm' && S.confirmAt && SDL_GetTicks() - S.confirmAt > 1200) S.confirm = 1;
    if (k == 'b') S.confirm = 2;
    SDL_UnlockMutex(lock);
    return;
  }
  int up = S.update;
  if (up == 4 && k) S.update = 0; // read
  SDL_UnlockMutex(lock);
  if (up && up != 4) return; // running
  if (up == 4) return; // its message was on screen
  SDL_LockMutex(lock);
  json_t *d = S.screen == LIVE ? json_incref(S.data) : NULL;
  S.dirty = true;
  SDL_UnlockMutex(lock);
  if (k == 'm' && d && newer(str(d, "app"), myVersion())) {
    SDL_LockMutex(lock);
    S.update = 1;
    SDL_UnlockMutex(lock);
  }
  json_t *a = d ? asking(d) : NULL;
  int n = d ? (int)json_array_size(json_object_get(d, "pictures")) : 0;
  if (a && askShown && json_equal(askShown, a)) {
    int rows = options(a);
    if (k == 'u' || k == 'd') sure = 0;
    if (k == 'u') choice = choice < 0 ? rows - 1 : (choice + rows - 1) % rows;
    if (k == 'd') choice = (choice + 1) % rows; // from nothing to the first
    if (k == 'l') turnPage(-1);
    if (k == 'r') turnPage(1);
    if (k == 'a' && choice >= 0) choose(a, choice);
    else if (k == 'a' && !askEnd) turnPage(1);
    if (k == 'b') snprintf(hidden, sizeof hidden, "%s", askId);
  } else if (!a) {
    if (k == 'a' && json_is_object(json_object_get(d, "ask"))) { hidden[0] = 0; json_decref(askShown); askShown = NULL; } // from its start
    else if (k == 'a' && page == 2) writeMessage();
    else if (k == 'a' && page == 3) pickMenu();
    if (k == 'b' && page == 3 && newName[0]) { newName[0] = 0; menuTurned = true; }
    if (page == 3 && k == 'u') step(-1);
    if (page == 3 && k == 'd') step(1);
    if (k == 't') page = (page + 1) % PAGES;
    if (k == 'p') page = (page + PAGES - 1) % PAGES;
    SDL_LockMutex(lock);
    S.wantChat = page == 2;
    S.wantMenu = page == 3;
    S.wantAll = page == 4;
    SDL_UnlockMutex(lock);
    if (page == 1 && k == 'l' && back < n - 1) back++;
    if (page == 1 && k == 'r' && back > 0) back--;
    if (page == 2 && k == 'u') scrollChat(120);
    if (page == 2 && k == 'd') scrollChat(-120);
  }
  json_decref(d);
}
#ifdef __SWITCH__
// A keyboard in the dock's USB port, or a wireless one with its own USB receiver. US layout.
static void keyboard(void) {
  static const char plain[] = "abcdefghijklmnopqrstuvwxyz1234567890\n\x1b\b\t -=[]\\#;'`,./", big[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZ!@#$%^&*()\n\x1b\b\t _+{}|~:\"~<>?";
  static HidKeyboardState was;
  static Uint32 since;
  static int held = -1;
  HidKeyboardState now = { 0 };
  if (!hidGetKeyboardStates(&now, 1)) return;
  bool shift = now.modifiers & HidKeyboardModifier_Shift, caps = now.modifiers & HidKeyboardModifier_CapsLock;
  for (int i = HidKeyboardKey_A; i <= HidKeyboardKey_Slash; i++) {
    bool on = hidKeyboardStateGetKey(&now, i), before = hidKeyboardStateGetKey(&was, i);
    if (on && !before) { held = i; since = SDL_GetTicks() + 450; }
    else if (!(on && held == i && SDL_GetTicks() > since)) continue;
    else since = SDL_GetTicks() + 45; // held down: again and again
    int k = i - HidKeyboardKey_A;
    bool letter = i <= HidKeyboardKey_Z;
    char c[2] = { (letter ? shift != caps : shift) ? big[k] : plain[k], 0 };
    if (c[0] == '\n' && !before) typed(c);
    else if (c[0] == '\t') { if (!before) key('t'); }
    else if (c[0] != '\n') typed(c);
  }
  if (held >= 0 && !hidKeyboardStateGetKey(&now, held)) held = -1;
  if (page == 2 && hidKeyboardStateGetKey(&now, HidKeyboardKey_UpArrow)) scrollChat(16);
  if (page == 2 && hidKeyboardStateGetKey(&now, HidKeyboardKey_DownArrow)) scrollChat(-16);
  was = now;
}
#endif
static void askAddress(void) {
#ifdef __SWITCH__
  SwkbdConfig k;
  char out[24] = "";
  if (R_FAILED(swkbdCreate(&k, 0))) return;
  swkbdConfigMakePresetDefault(&k);
  swkbdConfigSetHeaderText(&k, "Address of the PC");
  swkbdConfigSetGuideText(&k, "for example 192.168.1.20");
  swkbdConfigSetStringLenMax(&k, 15);
  if (R_SUCCEEDED(swkbdShow(&k, out, sizeof out))) useAddress(out);
  swkbdClose(&k);
#else
  if (getenv("QWS_MONITOR_IP")) useAddress(getenv("QWS_MONITOR_IP"));
#endif
}
static bool openFonts(void) {
#ifdef __SWITCH__
  if (R_FAILED(plInitialize(PlServiceType_User))) return false;
  PlFontData f;
  if (R_FAILED(plGetSharedFontByType(&f, PlSharedFontType_Standard))) return false;
  for (int i = 0; i < NFONT; i++) if (!(fonts[i] = TTF_OpenFontRW(SDL_RWFromConstMem(f.address, f.size), 1, SIZES[i]))) return false;
#else
  for (int i = 0; i < NFONT; i++) if (!(fonts[i] = TTF_OpenFont("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", SIZES[i]))) return false;
#endif
  return true;
}

int main(int argc, char **argv) {
#ifdef __SWITCH__
  if (argc > 0 && argv[0] && !strncmp(argv[0], "sdmc:/", 6) && strlen(argv[0]) < sizeof self) strcpy(self, argv[0]);
#else
  (void)argc; (void)argv;
  if (getenv("QWS_MONITOR_SELF")) snprintf(self, sizeof self, "%s", getenv("QWS_MONITOR_SELF"));
#endif
#ifdef __SWITCH__
  socketInitializeDefault();
  nifmInitialize(NifmServiceType_User);
  appletSetMediaPlaybackState(true); // the screen stays on while it is watched
#endif
  int code = 1;
  bool restart = false;
  SDL_Thread *net = NULL;
  SDL_Window *win = NULL;
  if (SDL_Init(SDL_INIT_VIDEO | SDL_INIT_JOYSTICK) < 0 || TTF_Init() < 0 || !(IMG_Init(IMG_INIT_JPG) & IMG_INIT_JPG)) goto end;
  win = SDL_CreateWindow("QWS Monitor", SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, W, H, SDL_WINDOW_SHOWN);
  R = win ? SDL_CreateRenderer(win, -1, SDL_RENDERER_ACCELERATED | SDL_RENDERER_PRESENTVSYNC) : NULL;
  if (win && !R) R = SDL_CreateRenderer(win, -1, SDL_RENDERER_SOFTWARE);
  if (!R || !openFonts()) goto end;
  SDL_RenderSetLogicalSize(R, W, H);
  lock = SDL_CreateMutex();
  if (!loadConfig()) goto end;
  net = SDL_CreateThreadWithStackSize(network, "network", 1024 * 1024, NULL);
#ifdef __SWITCH__
  PadState pad;
  padConfigureInput(1, HidNpadStyleSet_NpadStandard);
  padInitializeDefault(&pad);
  hidInitializeKeyboard();
#endif
  bool run = true;
  Uint32 drawn = 0;
  while (run) {
#ifdef __SWITCH__
    if (!appletMainLoop()) break;
    padUpdate(&pad);
    u64 down = padGetButtonsDown(&pad);
    if (down & HidNpadButton_Plus) run = false;
    if (down & HidNpadButton_X) findAgain();
    if (down & HidNpadButton_Y) askAddress();
    if (down & (HidNpadButton_R | HidNpadButton_ZR)) key('t');
    if (down & (HidNpadButton_L | HidNpadButton_ZL)) key('p');
    u64 heldDown = padGetButtons(&pad);
    if (page == 2 && !(down & (HidNpadButton_AnyUp | HidNpadButton_AnyDown))) { // held: it scrolls on
      if (heldDown & HidNpadButton_AnyUp) scrollChat(16);
      if (heldDown & HidNpadButton_AnyDown) scrollChat(-16);
    }
    keyboard();
    if (down & HidNpadButton_AnyUp) key('u');
    if (down & HidNpadButton_AnyDown) key('d');
    if (down & HidNpadButton_AnyLeft) key('l');
    if (down & HidNpadButton_AnyRight) key('r');
    if (down & HidNpadButton_A) key('a');
    if (down & HidNpadButton_Minus) key('m');
    if (down & HidNpadButton_B) key('b');
#endif
    SDL_Event e;
    while (SDL_PollEvent(&e)) {
      if (e.type == SDL_QUIT) run = false;
#ifndef __SWITCH__ // on the console SDL reports the USB keyboard as well: keyboard() reads it
      if (e.type == SDL_KEYDOWN && e.key.keysym.sym == SDLK_ESCAPE) run = false;
      if (e.type == SDL_KEYDOWN && page != 2 && e.key.keysym.sym == SDLK_x) findAgain();
      if (e.type == SDL_KEYDOWN && page != 2 && e.key.keysym.sym == SDLK_y) askAddress();
      if (e.type == SDL_KEYDOWN && page != 2 && e.key.keysym.sym < 128 && strchr("tudlrabm", e.key.keysym.sym)) key((char)e.key.keysym.sym);
      if (e.type == SDL_TEXTINPUT && page == 2) typed(e.text.text);
      if (e.type == SDL_KEYDOWN && page == 2 && (e.key.keysym.sym == SDLK_BACKSPACE || e.key.keysym.sym == SDLK_RETURN)) typed(e.key.keysym.sym == SDLK_RETURN ? "\n" : "\b");
#endif
      if (e.type == SDL_FINGERMOTION && askShown) { // moves the text of an approval, line by line
        static float moved;
        moved -= e.tfinger.dy * H;
        int h = TTF_FontLineSkip(fonts[askFont]), by = (int)(moved / h);
        if (by && pages()) { moveAsk(by); SDL_LockMutex(lock); S.dirty = true; SDL_UnlockMutex(lock); }
        moved -= by * h;
      }
      if (e.type == SDL_FINGERMOTION && page == 2) scrollChat(e.tfinger.dy * H);
      if (e.type == SDL_FINGERDOWN || e.type == SDL_MOUSEBUTTONDOWN) {
        int y = e.type == SDL_FINGERDOWN ? (int)(e.tfinger.y * H) : e.button.y;
        SDL_LockMutex(lock);
        if (S.screen == CHOOSING && y >= 240 && (y - 240) / 66 < S.npcs) S.pick = (y - 240) / 66;
        json_t *d = S.screen == LIVE ? json_incref(S.data) : NULL;
        SDL_UnlockMutex(lock);
        json_t *a = d ? asking(d) : NULL;
        if (a && askShown && json_equal(askShown, a)) { // a first touch chooses, a second on the same row confirms
          for (int i = 0; i < nRows; i++) if (y >= rowY[i] && y < rowY[i] + 46) { if (touched == i && choice == i) { touched = -1; key('a'); } else { choice = touched = i; if (i != 1) sure = 0; } }
        } else if (d && !a && page == 2) { if (y > 632 && y < 684) key('a'); } // the chat is moved with the finger
        else if (d && !a && page == 3) { // a first touch chooses, a second opens
          int i = firstRow + (y - MENU_TOP) / ROW_H;
          if (y >= MENU_TOP && y < MENU_TOP + MENU_ROWS * ROW_H && can(i)) { if (i == at && touched == i) { touched = -1; key('a'); } else at = touched = i; }
        } else if (d && !a) key('t');
        json_decref(d);
        SDL_LockMutex(lock);
        S.dirty = true;
        SDL_UnlockMutex(lock);
      }
    }
    SDL_LockMutex(lock);
    bool dirty = S.dirty, updated = S.update == 3;
    S.dirty = false;
    SDL_UnlockMutex(lock);
    if (dirty || SDL_GetTicks() - drawn > 1000) { draw(); drawn = SDL_GetTicks(); }
    else SDL_Delay(30);
    if (updated) { SDL_Delay(900); restart = true; run = false; }
#ifndef __SWITCH__
    const char *keysFile = getenv("QWS_MONITOR_KEYS"); // for the test: buttons to press, from a file
    FILE *kf = keysFile ? fopen(keysFile, "r") : NULL;
    if (kf) {
      for (int k; (k = fgetc(kf)) != EOF;) {
        if (k == '"') { // what follows is typed on a keyboard, up to the line's end and with it
          for (int c; (c = fgetc(kf)) != EOF;) { char one[2] = { c == '<' ? '\b' : (char)c, 0 }; typed(one); if (c == '\n') break; }
        } else if (strchr("tpudlrabm", k)) key((char)k);
        draw();
      }
      fclose(kf);
      remove(keysFile);
    }
    const char *shot = getenv("QWS_MONITOR_SHOT"); // for the test: a picture of the window, now and then
    if (shot) {
      draw();
      SDL_Surface *s = SDL_CreateRGBSurfaceWithFormat(0, W, H, 32, SDL_PIXELFORMAT_ARGB8888);
      draw();
      SDL_RenderReadPixels(R, NULL, SDL_PIXELFORMAT_ARGB8888, s->pixels, s->pitch);
      SDL_SaveBMP(s, shot);
      SDL_FreeSurface(s);
      SDL_Delay(300);
    }
#endif
  }
  code = 0;
end:
  if (code) SDL_Log("QWS Monitor: %s", SDL_GetError());
  if (lock) { SDL_LockMutex(lock); S.quit = true; SDL_UnlockMutex(lock); }
  if (net) SDL_WaitThread(net, NULL);
  for (int i = 0; i < NFONT; i++) if (fonts[i]) TTF_CloseFont(fonts[i]);
  if (R) SDL_DestroyRenderer(R);
  if (win) SDL_DestroyWindow(win);
  IMG_Quit();
  TTF_Quit();
  SDL_Quit();
#ifdef __SWITCH__
  plExit();
  appletSetMediaPlaybackState(false);
  nifmExit();
  socketExit();
  char again[sizeof self + 2];
  snprintf(again, sizeof again, "\"%s\"", self); // in quotes: the path may have spaces
  if (restart && envHasNextLoad()) envSetNextLoad(self, again); // the loader starts the new file
#else
  if (restart) puts("RESTART");
#endif
  return code;
}
