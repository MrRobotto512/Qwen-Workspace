// QWS Monitor: shows the monitor of Qwen Workspace on a Nintendo Switch on the same network.
// It finds QWS by itself, is allowed once on the PC, and only looks.
// The same file builds for a PC (make -C switch pc) to test it against a real QWS.
#include <SDL2/SDL.h>
#include <SDL2/SDL_ttf.h>
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <jansson.h>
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

#define W 1280
#define H 720
#define PORT 8932
#define MAX_PC 6
#define BODY_MAX (256 * 1024)

typedef struct { char name[48]; char ip[24]; char id[24]; int port; } Pc; // id: one QWS, whichever address it answers from
typedef enum { FINDING, CHOOSING, PAIRING, REFUSED, LIVE, LOST } Screen;

// Shared between the network thread and the screen, under `lock`.
static SDL_mutex *lock;
static struct {
  Screen screen;
  Pc pcs[MAX_PC];
  int npcs, pick;       // pick: the one asked for now, -1 for none
  char pin[8], note[160];
  char manual[24];      // an address the user typed
  json_t *data;         // the last figures
  Uint32 dataAt;
  bool dirty, quit, again; // again: search anew
} S = { .pick = -1, .dirty = true };

static char key[65];
static char savedIp[24];
static int savedPort = PORT;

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
static void saveConfig(void) {
  mkdir(CONFIG_DIR, 0777);
  char path[256];
  configPath(path, sizeof path);
  json_t *j = json_pack("{s:s, s:s, s:i}", "key", key, "ip", savedIp, "port", savedPort);
  if (j) { json_dump_file(j, path, JSON_INDENT(2)); json_decref(j); }
}
static void loadConfig(void) {
  char path[256];
  configPath(path, sizeof path);
  json_t *j = json_load_file(path, 0, NULL);
  const char *k = json_string_value(json_object_get(j, "key"));
  const char *ip = json_string_value(json_object_get(j, "ip"));
  if (k && strlen(k) == 64 && strspn(k, "0123456789abcdef") == 64) strcpy(key, k);
  if (ip && strlen(ip) < sizeof savedIp) strcpy(savedIp, ip);
  int port = (int)json_integer_value(json_object_get(j, "port"));
  if (port > 0 && port < 65536) savedPort = port;
  json_decref(j);
  if (!key[0]) {
    unsigned char b[32];
    randomBytes(b, sizeof b);
    for (int i = 0; i < 32; i++) sprintf(key + i * 2, "%02x", b[i]);
    saveConfig();
  }
}

// ---------- network ----------
static bool waitFor(int fd, short what, int ms) {
  struct pollfd p = { .fd = fd, .events = what };
  return poll(&p, 1, ms) > 0 && (p.revents & what);
}
// One HTTP request. Returns the status and the body (to free), or 0 when the PC did not answer.
static int request(const Pc *pc, const char *method, const char *path, char **body) {
  *body = NULL;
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
  socklen_t len = sizeof err;
  if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &len) < 0 || err) goto end;
  char head[512];
  int n = snprintf(head, sizeof head, "%s %s HTTP/1.0\r\nHost: %s\r\nX-QWS-Device: %s\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", method, path, pc->ip, key);
  for (int sent = 0; sent < n;) {
    if (!waitFor(fd, POLLOUT, 2500)) goto end;
    ssize_t k = send(fd, head + sent, n - sent, 0);
    if (k < 0) { if (errno == EAGAIN || errno == EWOULDBLOCK) continue; goto end; }
    sent += k;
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
  if (split && sscanf(buf, "HTTP/%*d.%*d %d", &status) == 1) *body = strdup(split + 4);
  else status = 0;
end:
  free(buf);
  close(fd);
  return status;
}

static bool quitting(void) { SDL_LockMutex(lock); bool q = S.quit; SDL_UnlockMutex(lock); return q; }
static void show(Screen s, const char *fmt, ...) {
  va_list a;
  va_start(a, fmt);
  SDL_LockMutex(lock);
  S.screen = s;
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
  struct sockaddr_in to = { .sin_family = AF_INET, .sin_port = htons(savedPort), .sin_addr.s_addr = htonl(INADDR_BROADCAST) };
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

// Asks until the PC allows this console, then fetches the figures again and again.
static void follow(Pc pc) {
  int missed = 0;
  SDL_LockMutex(lock);
  S.again = false;
  SDL_UnlockMutex(lock);
  while (!quitting()) {
    SDL_LockMutex(lock);
    bool again = S.again;
    SDL_UnlockMutex(lock);
    if (again) return;
    char *body;
    int status = request(&pc, "GET", "/monitor", &body);
    if (status == 200) {
      json_t *j = json_loads(body, 0, NULL);
      if (j && json_object_get(j, "phase")) {
        missed = 0;
        if (strcmp(savedIp, pc.ip) || savedPort != pc.port) { snprintf(savedIp, sizeof savedIp, "%s", pc.ip); savedPort = pc.port; saveConfig(); }
        SDL_LockMutex(lock);
        json_decref(S.data);
        S.data = j;
        j = NULL;
        S.dataAt = SDL_GetTicks();
        S.screen = LIVE;
        S.dirty = true;
        SDL_UnlockMutex(lock);
      } else missed++; // QWS answers, its window does not yet
      json_decref(j);
    } else if (status == 401) {
      free(body);
      status = request(&pc, "POST", "/pair?name=Nintendo%20Switch", &body);
      json_t *j = body ? json_loads(body, 0, NULL) : NULL;
      const char *st = json_string_value(json_object_get(j, "state"));
      const char *pin = json_string_value(json_object_get(j, "pin"));
      const char *name = json_string_value(json_object_get(j, "pc"));
      if (st && !strcmp(st, "waiting") && pin) {
        SDL_LockMutex(lock);
        snprintf(S.pin, sizeof S.pin, "%s", pin);
        SDL_UnlockMutex(lock);
        show(PAIRING, "%s", name ? name : pc.ip);
      } else if (st && !strcmp(st, "refused")) show(REFUSED, "%s did not allow this console. Press X to ask again in a minute.", name ? name : pc.ip);
      else if (st && !strcmp(st, "busy")) show(REFUSED, "%s is asking about another device. This goes on by itself.", name ? name : pc.ip);
      json_decref(j);
      missed = 0;
    } else missed++;
    free(body);
    if (missed >= 3) show(LOST, "No answer from %s (%s). Is QWS running there?", pc.name, pc.ip);
    nap(missed >= 3 ? 3000 : 1000);
  }
}

static int network(void *unused) {
  (void)unused;
  if (savedIp[0]) { // the PC from last time first
    Pc pc = { .port = savedPort };
    snprintf(pc.ip, sizeof pc.ip, "%s", savedIp);
    snprintf(pc.name, sizeof pc.name, "your PC");
    char *body;
    int status = request(&pc, "GET", "/monitor", &body);
    free(body);
    if (status) follow(pc);
  }
  while (!quitting()) {
    SDL_LockMutex(lock);
    S.again = false;
    S.pick = -1;
    S.npcs = 0;
    Pc typed = { .name = "your PC", .port = PORT };
    strcpy(typed.ip, S.manual);
    S.manual[0] = 0;
    SDL_UnlockMutex(lock);
    show(FINDING, "%s", "");
    if (typed.ip[0]) { follow(typed); continue; }
    while (!quitting()) {
      search(1500);
      SDL_LockMutex(lock);
      if (S.again) { SDL_UnlockMutex(lock); break; }
      int n = S.npcs, pick = S.pick;
      if (n == 1 && pick < 0) pick = S.pick = 0;
      Pc pc = pick >= 0 && pick < n ? S.pcs[pick] : (Pc){ 0 };
      if (n > 1 && pick < 0) { S.screen = CHOOSING; S.dirty = true; }
      SDL_UnlockMutex(lock);
      if (pc.ip[0]) { follow(pc); break; }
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
static void logo(int y) {
  text(F38, 0, y, W, 1, TEXT, "QWS Monitor");
}
static void draw(void) {
  SDL_LockMutex(lock);
  Screen s = S.screen;
  json_t *d = json_incref(S.data);
  char pin[8], note[160];
  strcpy(pin, S.pin);
  strcpy(note, S.note);
  Pc pcs[MAX_PC];
  memcpy(pcs, S.pcs, sizeof pcs);
  int n = S.npcs;
  Uint32 age = SDL_GetTicks() - S.dataAt;
  SDL_UnlockMutex(lock);
  SDL_SetRenderDrawColor(R, BG.r, BG.g, BG.b, 255);
  SDL_RenderClear(R);
  const char *keys = "X  Find again      +  Close";
  if ((s == LIVE || s == LOST) && d) drawLive(d, s == LOST || age > 12000);
  else if (s == PAIRING) {
    logo(90);
    textf(F26, 60, 190, W - 120, 1, DIM, "%s is asking whether this Switch may show the monitor.", note);
    text(F72, 0, 270, W, 1, ACCENT, pin);
    text(F26, 60, 400, W - 120, 1, TEXT, "Is the same number shown in QWS? Then click Allow there.");
  } else if (s == CHOOSING) {
    logo(90);
    text(F26, 60, 180, W - 120, 1, DIM, "More than one QWS was found. Touch the one you want.");
    for (int i = 0; i < n; i++) {
      panel(340, 240 + i * 66, 600, 56);
      text(F26, 360, 250 + i * 66, 380, 0, TEXT, pcs[i].name);
      text(F20, 740, 254 + i * 66, 180, 2, FAINT, pcs[i].ip);
    }
  } else if (s == REFUSED || s == LOST) {
    logo(90);
    text(F26, 60, 300, W - 120, 1, TEXT, note);
  } else {
    logo(90);
    text(F26, 60, 240, W - 120, 1, TEXT, "Looking for QWS on your network…");
    text(F20, 60, 330, W - 120, 1, DIM, "On the PC: QWS → Settings → Remote sessions → Show the monitor on other devices → Save.");
    text(F20, 60, 366, W - 120, 1, DIM, "If Windows asks, allow QWS on private networks. Both need to be on the same network.");
    text(F20, 60, 402, W - 120, 1, DIM, "Not found? Press Y and enter the address of the PC.");
  }
  text(F16, 20, H - 26, 900, 0, FAINT, s == LIVE ? keys : "X  Find again      Y  Enter an address      +  Close");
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
  (void)argc; (void)argv;
#ifdef __SWITCH__
  socketInitializeDefault();
  nifmInitialize(NifmServiceType_User);
  appletSetMediaPlaybackState(true); // the screen stays on while it is watched
#endif
  int code = 1;
  SDL_Thread *net = NULL;
  SDL_Window *win = NULL;
  if (SDL_Init(SDL_INIT_VIDEO | SDL_INIT_JOYSTICK) < 0 || TTF_Init() < 0) goto end;
  win = SDL_CreateWindow("QWS Monitor", SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, W, H, SDL_WINDOW_SHOWN);
  R = win ? SDL_CreateRenderer(win, -1, SDL_RENDERER_ACCELERATED | SDL_RENDERER_PRESENTVSYNC) : NULL;
  if (win && !R) R = SDL_CreateRenderer(win, -1, SDL_RENDERER_SOFTWARE);
  if (!R || !openFonts()) goto end;
  SDL_RenderSetLogicalSize(R, W, H);
  lock = SDL_CreateMutex();
  loadConfig();
  net = SDL_CreateThread(network, "network", NULL);
#ifdef __SWITCH__
  PadState pad;
  padConfigureInput(1, HidNpadStyleSet_NpadStandard);
  padInitializeDefault(&pad);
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
#endif
    SDL_Event e;
    while (SDL_PollEvent(&e)) {
      if (e.type == SDL_QUIT) run = false;
      if (e.type == SDL_KEYDOWN && e.key.keysym.sym == SDLK_ESCAPE) run = false;
      if (e.type == SDL_KEYDOWN && e.key.keysym.sym == SDLK_x) findAgain();
      if (e.type == SDL_KEYDOWN && e.key.keysym.sym == SDLK_y) askAddress();
      if (e.type == SDL_FINGERDOWN || e.type == SDL_MOUSEBUTTONDOWN) {
        int y = e.type == SDL_FINGERDOWN ? (int)(e.tfinger.y * H) : e.button.y;
        SDL_LockMutex(lock);
        if (S.screen == CHOOSING && y >= 240 && (y - 240) / 66 < S.npcs) S.pick = (y - 240) / 66;
        SDL_UnlockMutex(lock);
      }
    }
    SDL_LockMutex(lock);
    bool dirty = S.dirty;
    S.dirty = false;
    SDL_UnlockMutex(lock);
    if (dirty || SDL_GetTicks() - drawn > 1000) { draw(); drawn = SDL_GetTicks(); }
    else SDL_Delay(30);
#ifndef __SWITCH__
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
  TTF_Quit();
  SDL_Quit();
#ifdef __SWITCH__
  plExit();
  appletSetMediaPlaybackState(false);
  nifmExit();
  socketExit();
#endif
  return code;
}
