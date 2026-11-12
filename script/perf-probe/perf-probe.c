// Measures a Hyprland window's response to keys from what the compositor
// draws. Frames come from hyprland-toplevel-export-v1 and keys are sent with
// Hyprland's sendshortcut dispatcher, which hands the key to the window
// without moving keyboard focus away from whatever the person at the desk is
// using.
//
//   perf-probe type <address> <presses> [keys [x y w h]]
//       keys: comma-separated, pressed in turn (default "m,BackSpace")
//       x y w h: area to watch, in buffer pixels (default: whole window)
//   perf-probe scroll <address> <key> <presses_per_s> <seconds> [frames_dir]
//       presses <key> at a steady rate, like a held key, and captures every
//       frame; frames_dir gets each changed frame as a PPM
//   perf-probe rate <address> <frames> <ignore_damage>
//   perf-probe shot <address> <dir>       writes <dir>/frame-0000.ppm
//
// <address> is the window's hex address from `hyprctl -j clients`.
//
// With PERF_PROBE_KEYS=virtual, keys go through a zwp_virtual_keyboard_v1 on
// the compositor the probe connects to instead, and reach whichever window
// has keyboard focus there. Use it only against a nested Hyprland (see
// docs/rewrite/performance-baseline.md), never the session someone is using.
// sendshortcut moves keyboard focus to the window and back for every key,
// which drops focus from a list row between presses, so keyboard
// scrolling needs the virtual keyboard.
#define _GNU_SOURCE
#include <errno.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>
#include <wayland-client.h>
#include <xkbcommon/xkbcommon.h>

#include "hyprland-toplevel-export-v1-client-protocol.h"
#include "virtual-keyboard-unstable-v1-client-protocol.h"

// The export protocol's version 2 request names this interface; the probe
// never uses it, so an empty definition satisfies the linker.
const struct wl_interface zwlr_foreign_toplevel_handle_v1_interface = { "zwlr_foreign_toplevel_handle_v1", 3, 0, NULL, 0, NULL };

static struct wl_display *display;
static struct wl_shm *shm;
static struct hyprland_toplevel_export_manager_v1 *exporter;
static uint32_t handle;
static struct wl_seat *seat;
static struct zwp_virtual_keyboard_manager_v1 *vkbd_manager;
static struct zwp_virtual_keyboard_v1 *vkbd;
static struct xkb_keymap *keymap;

static double now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}

static void die(const char *message) {
  fprintf(stderr, "perf-probe: %s\n", message);
  exit(1);
}

static void global(void *data, struct wl_registry *registry, uint32_t name, const char *interface, uint32_t version) {
  (void)data;
  if (!strcmp(interface, wl_shm_interface.name)) shm = wl_registry_bind(registry, name, &wl_shm_interface, 1);
  else if (!strcmp(interface, hyprland_toplevel_export_manager_v1_interface.name))
    exporter = wl_registry_bind(registry, name, &hyprland_toplevel_export_manager_v1_interface, version < 2 ? version : 2);
  else if (!strcmp(interface, wl_seat_interface.name) && !seat) seat = wl_registry_bind(registry, name, &wl_seat_interface, 1);
  else if (!strcmp(interface, zwp_virtual_keyboard_manager_v1_interface.name))
    vkbd_manager = wl_registry_bind(registry, name, &zwp_virtual_keyboard_manager_v1_interface, 1);
}
static void global_remove(void *data, struct wl_registry *registry, uint32_t name) { (void)data; (void)registry; (void)name; }
static const struct wl_registry_listener registry_listener = { global, global_remove };

// One shared-memory buffer, reallocated when the window size changes.
static struct {
  uint32_t format, width, height, stride;
  size_t size;
  void *data;
  struct wl_buffer *buffer;
} shot;

static void ensure_buffer(uint32_t format, uint32_t width, uint32_t height, uint32_t stride) {
  if (shot.buffer && shot.format == format && shot.width == width && shot.height == height && shot.stride == stride) return;
  if (shot.buffer) {
    wl_buffer_destroy(shot.buffer);
    munmap(shot.data, shot.size);
  }
  shot.format = format; shot.width = width; shot.height = height; shot.stride = stride;
  shot.size = (size_t)stride * height;
  int fd = memfd_create("perf-probe", MFD_CLOEXEC);
  if (fd < 0 || ftruncate(fd, shot.size) < 0) die("cannot allocate the frame buffer");
  shot.data = mmap(NULL, shot.size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (shot.data == MAP_FAILED) die("cannot map the frame buffer");
  struct wl_shm_pool *pool = wl_shm_create_pool(shm, fd, shot.size);
  shot.buffer = wl_shm_pool_create_buffer(pool, 0, width, height, stride, format);
  wl_shm_pool_destroy(pool);
  close(fd);
}

// A capture in flight. `state` goes 0 (waiting for the buffer description),
// 1 (copy requested), 2 (ready) or -1 (failed).
static struct {
  struct hyprland_toplevel_export_frame_v1 *frame;
  int ignore_damage;
  int state;
  int have_format;
  uint32_t format, width, height, stride;
  double ready_ms;    // compositor timestamp, CLOCK_MONOTONIC
  double received_ms; // when this process saw `ready`
} cap;

static void on_buffer(void *d, struct hyprland_toplevel_export_frame_v1 *f, uint32_t format, uint32_t w, uint32_t h, uint32_t stride) {
  (void)d; (void)f;
  if (cap.have_format) return;
  cap.have_format = 1;
  cap.format = format; cap.width = w; cap.height = h; cap.stride = stride;
}
static void on_damage(void *d, struct hyprland_toplevel_export_frame_v1 *f, uint32_t x, uint32_t y, uint32_t w, uint32_t h) {
  (void)d; (void)f; (void)x; (void)y; (void)w; (void)h;
}
static void on_flags(void *d, struct hyprland_toplevel_export_frame_v1 *f, uint32_t flags) { (void)d; (void)f; (void)flags; }
static void on_ready(void *d, struct hyprland_toplevel_export_frame_v1 *f, uint32_t sec_hi, uint32_t sec_lo, uint32_t nsec) {
  (void)d; (void)f;
  cap.received_ms = now_ms();
  cap.ready_ms = (double)(((uint64_t)sec_hi << 32) | sec_lo) * 1e3 + nsec / 1e6;
  cap.state = 2;
}
static void on_failed(void *d, struct hyprland_toplevel_export_frame_v1 *f) { (void)d; (void)f; cap.state = -1; }
static void on_dmabuf(void *d, struct hyprland_toplevel_export_frame_v1 *f, uint32_t format, uint32_t w, uint32_t h) {
  (void)d; (void)f; (void)format; (void)w; (void)h;
}
static void on_buffer_done(void *d, struct hyprland_toplevel_export_frame_v1 *f) {
  (void)d;
  if (!cap.have_format) { cap.state = -1; return; }
  ensure_buffer(cap.format, cap.width, cap.height, cap.stride);
  hyprland_toplevel_export_frame_v1_copy(f, shot.buffer, cap.ignore_damage);
  cap.state = 1;
}
static const struct hyprland_toplevel_export_frame_v1_listener frame_listener = {
  on_buffer, on_damage, on_flags, on_ready, on_failed, on_dmabuf, on_buffer_done,
};

static void start_capture(int ignore_damage) {
  if (cap.frame) hyprland_toplevel_export_frame_v1_destroy(cap.frame);
  memset(&cap, 0, sizeof cap);
  cap.ignore_damage = ignore_damage;
  cap.frame = hyprland_toplevel_export_manager_v1_capture_toplevel(exporter, 0, handle);
  hyprland_toplevel_export_frame_v1_add_listener(cap.frame, &frame_listener, NULL);
}

// Reads and dispatches Wayland events until `deadline` (CLOCK_MONOTONIC ms)
// or until the capture changes state.
static void pump(double deadline) {
  int before = cap.state;
  while (cap.state == before) {
    while (wl_display_prepare_read(display) != 0) wl_display_dispatch_pending(display);
    if (wl_display_flush(display) < 0 && errno != EAGAIN) die("lost the Wayland connection");
    double left = deadline - now_ms();
    if (left < 0) left = 0;
    struct pollfd p = { wl_display_get_fd(display), POLLIN, 0 };
    int n = poll(&p, 1, (int)(left + 0.999));
    if (n > 0) {
      if (wl_display_read_events(display) < 0) die("lost the Wayland connection");
    } else {
      wl_display_cancel_read(display);
    }
    wl_display_dispatch_pending(display);
    if (now_ms() >= deadline) break;
  }
}

// Blocks until the capture is ready or failed. Returns 0 when ready.
static int finish_capture(double timeout_ms) {
  double deadline = now_ms() + timeout_ms;
  while (cap.state >= 0 && cap.state < 2 && now_ms() < deadline) pump(deadline);
  return cap.state == 2 ? 0 : -1;
}

static uint64_t frame_hash(void) {
  uint64_t h = 1469598103934665603ULL;
  const uint64_t *p = shot.data;
  size_t n = shot.size / 8;
  for (size_t i = 0; i < n; i++) h = (h ^ p[i]) * 1099511628211ULL;
  return h;
}

// Bounding box of the pixels inside `area` that differ from `base` (alpha
// ignored).
struct box { int count, x0, y0, x1, y1; };
struct area { uint32_t x, y, w, h; };
static struct box diff(const uint8_t *base, struct area r) {
  struct box b = { 0, 1 << 30, 1 << 30, -1, -1 };
  uint32_t ye = r.y + r.h < shot.height ? r.y + r.h : shot.height, xe = r.x + r.w < shot.width ? r.x + r.w : shot.width;
  for (uint32_t y = r.y; y < ye; y++) {
    const uint32_t *a = (const uint32_t *)(base + (size_t)y * shot.stride);
    const uint32_t *c = (const uint32_t *)((const uint8_t *)shot.data + (size_t)y * shot.stride);
    for (uint32_t x = r.x; x < xe; x++) {
      if ((a[x] ^ c[x]) & 0x00ffffffu) {
        b.count++;
        if ((int)x < b.x0) b.x0 = x;
        if ((int)x > b.x1) b.x1 = x;
        if ((int)y < b.y0) b.y0 = y;
        if ((int)y > b.y1) b.y1 = y;
      }
    }
  }
  return b;
}

// Opens Hyprland's request socket and writes one command. The reply is
// read later so waiting for it does not delay frame handling.
static int hypr_send(const char *command) {
  const char *runtime = getenv("XDG_RUNTIME_DIR"), *instance = getenv("HYPRLAND_INSTANCE_SIGNATURE");
  if (!runtime || !instance) die("not inside a Hyprland session");
  struct sockaddr_un addr = { .sun_family = AF_UNIX };
  snprintf(addr.sun_path, sizeof addr.sun_path, "%s/hypr/%s/.socket.sock", runtime, instance);
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (fd < 0 || connect(fd, (struct sockaddr *)&addr, sizeof addr) < 0) die("cannot reach the Hyprland socket");
  if (write(fd, command, strlen(command)) < 0) die("cannot write to the Hyprland socket");
  return fd;
}
// Returned by send_key for a virtual key, which has no reply to read.
#define VIRTUAL_KEY_SENT (1 << 30)

static void hypr_reply(int fd) {
  if (fd == VIRTUAL_KEY_SENT) return;
  char reply[256] = { 0 };
  ssize_t n = read(fd, reply, sizeof reply - 1);
  close(fd);
  if (n <= 0 || strncmp(reply, "ok", 2)) fprintf(stderr, "perf-probe: Hyprland answered \"%s\"\n", reply);
}
static void setup_virtual_keyboard(void) {
  if (!seat || !vkbd_manager) die("the compositor offers no zwp_virtual_keyboard_manager_v1");
  struct xkb_context *context = xkb_context_new(XKB_CONTEXT_NO_FLAGS);
  struct xkb_rule_names names = { .layout = "us" };
  keymap = context ? xkb_keymap_new_from_names(context, &names, XKB_KEYMAP_COMPILE_NO_FLAGS) : NULL;
  if (!keymap) die("cannot build a keymap");
  char *text = xkb_keymap_get_as_string(keymap, XKB_KEYMAP_FORMAT_TEXT_V1);
  size_t size = strlen(text) + 1;
  int fd = memfd_create("perf-probe-keymap", MFD_CLOEXEC);
  if (fd < 0 || write(fd, text, size) != (ssize_t)size) die("cannot write the keymap");
  free(text);
  vkbd = zwp_virtual_keyboard_manager_v1_create_virtual_keyboard(vkbd_manager, seat);
  zwp_virtual_keyboard_v1_keymap(vkbd, WL_KEYBOARD_KEYMAP_FORMAT_XKB_V1, fd, size);
  close(fd);
  wl_display_roundtrip(display);
}

// Evdev code (xkb keycode - 8) of the unshifted key that produces `name`.
static uint32_t evdev_code(const char *name) {
  xkb_keysym_t sym = xkb_keysym_from_name(name, XKB_KEYSYM_NO_FLAGS);
  if (sym == XKB_KEY_NoSymbol) die("unknown key name");
  for (xkb_keycode_t code = xkb_keymap_min_keycode(keymap); code <= xkb_keymap_max_keycode(keymap); code++) {
    const xkb_keysym_t *syms;
    if (xkb_keymap_key_get_syms_by_level(keymap, code, 0, 0, &syms) > 0 && syms[0] == sym) return code - 8;
  }
  die("no key on the keymap produces that key name");
  return 0;
}

static int send_key(const char *address, const char *key) {
  if (vkbd) {
    uint32_t code = evdev_code(key), time = (uint32_t)now_ms();
    zwp_virtual_keyboard_v1_key(vkbd, time, code, WL_KEYBOARD_KEY_STATE_PRESSED);
    zwp_virtual_keyboard_v1_key(vkbd, time, code, WL_KEYBOARD_KEY_STATE_RELEASED);
    wl_display_flush(display);
    return VIRTUAL_KEY_SENT;
  }
  char command[256];
  snprintf(command, sizeof command, "dispatch sendshortcut , %s, address:%s", key, address);
  return hypr_send(command);
}

static int compare(const void *a, const void *b) {
  double x = *(const double *)a, y = *(const double *)b;
  return (x > y) - (x < y);
}
static void summary(const char *label, double *v, int n) {
  if (!n) { printf("%s: no samples\n", label); return; }
  qsort(v, n, sizeof *v, compare);
  double sum = 0;
  for (int i = 0; i < n; i++) sum += v[i];
  printf("%s: n=%d min %.1f median %.1f p90 %.1f max %.1f mean %.1f ms\n", label, n, v[0],
         n % 2 ? v[n / 2] : (v[n / 2 - 1] + v[n / 2]) / 2, v[(int)((n - 1) * 0.9 + 0.5)], v[n - 1], sum / n);
}

// Presses keys in turn from the comma-separated `keys` (such as "m,BackSpace",
// which leaves the text as it was) and, after each, waits for the first
// frame whose change inside `area` from the frame before the press is at
// least `min_width` pixels wide, which a typed or deleted glyph is and a
// blinking caret is not.
static int cmd_type(const char *address, int presses, const char *keys, struct area area) {
  const int min_width = 6;
  char list[256], *names[32];
  int count = 0;
  snprintf(list, sizeof list, "%s", keys);
  for (char *k = strtok(list, ","); k && count < 32; k = strtok(NULL, ",")) names[count++] = k;
  if (!count) die("no keys given");
  double *received = calloc(presses, sizeof *received), *composited = calloc(presses, sizeof *composited);
  int got = 0, stamped = 0, i = 0, fd = -1;
  uint8_t *base = NULL;
  srand((unsigned)now_ms());
  // Frames are captured back to back the whole time, so the compositor
  // draws at its refresh rate, and each press is sent at a random time
  // while a capture is in flight, so it lands at a random point in the
  // refresh cycle, as it does on a real display.
  double next = now_ms() + 500, t0 = 0;
  start_capture(1);
  while (i < presses) {
    double limit = now_ms() + 2000;
    while (cap.state == 0 || cap.state == 1) {
      if (fd < 0 && base && now_ms() >= next) {
        t0 = now_ms();
        fd = send_key(address, names[i % count]);
      }
      if (now_ms() > limit) die("no frame within 2 s; is the window on a visible workspace?");
      pump(fd < 0 && next < limit ? next : limit);
    }
    if (cap.state < 0) die("the compositor refused the capture");
    if (fd < 0) {
      // The newest frame from before the press.
      base = realloc(base, shot.size);
      memcpy(base, shot.data, shot.size);
    } else {
      struct box b = diff(base, area);
      int found = b.count && b.x1 - b.x0 + 1 >= min_width;
      if (found || now_ms() - t0 > 1500) {
        hypr_reply(fd);
        fd = -1;
        if (found) {
          received[got++] = cap.received_ms - t0;
          double c = cap.ready_ms - t0;
          if (c > 0 && c <= cap.received_ms - t0 + 1) composited[stamped++] = c;
          printf("press %2d %-9s %6.1f ms to frame received, %6.1f ms to compositor stamp, change %d px in %dx%d at %d,%d\n",
                 i + 1, names[i % count], cap.received_ms - t0, c, b.count, b.x1 - b.x0 + 1, b.y1 - b.y0 + 1, b.x0, b.y0);
          fflush(stdout);
        } else {
          fprintf(stderr, "press %d: no visible change within 1.5 s\n", i + 1);
        }
        i++;
        next = now_ms() + 300 + rand() % 300;
      }
    }
    start_capture(1);
  }
  summary("key to frame received", received, got);
  summary("key to compositor stamp", composited, stamped);
  return got == presses ? 0 : 1;
}

static void write_ppm(const char *dir, int index) {
  char path[4096];
  snprintf(path, sizeof path, "%s/frame-%04d.ppm", dir, index);
  FILE *f = fopen(path, "wb");
  if (!f) return;
  fprintf(f, "P6\n%u %u\n255\n", shot.width, shot.height);
  uint8_t *row = malloc(shot.width * 3);
  for (uint32_t y = 0; y < shot.height; y++) {
    const uint32_t *px = (const uint32_t *)((const uint8_t *)shot.data + (size_t)y * shot.stride);
    for (uint32_t x = 0; x < shot.width; x++) {
      // XRGB/ARGB8888 little endian; other formats come out with swapped channels.
      row[x * 3] = px[x] >> 16; row[x * 3 + 1] = px[x] >> 8; row[x * 3 + 2] = px[x];
    }
    fwrite(row, 1, shot.width * 3, f);
  }
  free(row);
  fclose(f);
}

// Presses `key` at a steady rate for `seconds`, like a held key, while
// capturing every frame. Reports, per press, the time to the first changed
// frame, and over the whole run how many frames changed against what a
// 60 Hz display could have shown.
static int cmd_scroll(const char *address, const char *key, double rate, double seconds, const char *frames_dir) {
  const int max = 20000, max_presses = 4000;
  double *stamp = calloc(max, sizeof *stamp), *pressed = calloc(max_presses, sizeof *pressed);
  uint64_t *hash = calloc(max, sizeof *hash);
  int n = 0, presses = 0, fd = -1;
  const double step = 1e3 / rate, tail = 1000.0;
  double start = now_ms() + 300, stop = start + seconds * 1e3, end = stop + tail, next = start;
  start_capture(1);
  while (now_ms() < end && n < max) {
    if (now_ms() >= next && now_ms() < stop && presses < max_presses) {
      if (fd >= 0) hypr_reply(fd);
      pressed[presses++] = now_ms();
      fd = send_key(address, key);
      next += step;
    }
    pump(now_ms() < stop ? next : end);
    if (cap.state == 2) {
      stamp[n] = cap.ready_ms;
      hash[n] = frame_hash();
      if (frames_dir && (n == 0 || hash[n] != hash[n - 1])) write_ppm(frames_dir, n);
      n++;
      start_capture(1);
    } else if (cap.state == -1) {
      die("the compositor refused the capture");
    }
  }
  if (fd >= 0) hypr_reply(fd);

  int first = -1, last = -1, changed = 0;
  for (int i = 1; i < n; i++)
    if (hash[i] != hash[i - 1]) { if (first < 0) first = i; last = i; }
  if (first < 0) { printf("captured %d frames, none changed\n", n); return 1; }
  double longest = 0, prev = stamp[first], captured_gap = 0;
  int late = 0;
  for (int i = first; i <= last; i++) {
    if (i > first && stamp[i] - stamp[i - 1] > captured_gap) captured_gap = stamp[i] - stamp[i - 1];
    if (hash[i] == hash[i - 1]) continue;
    changed++;
    double gap = stamp[i] - prev;
    if (gap > longest) longest = gap;
    if (gap > 1.5 * 1000.0 / 60) late++;
    prev = stamp[i];
  }
  // Each press against the first changed frame stamped after it. A press
  // whose next change belongs to a later press counts as shown late.
  double *latency = calloc(presses, sizeof *latency);
  int answered = 0, j = 1;
  for (int p = 0; p < presses; p++) {
    while (j < n && (stamp[j] <= pressed[p] || hash[j] == hash[j - 1])) j++;
    if (j < n) latency[answered++] = stamp[j] - pressed[p];
  }
  double span = stamp[last] - stamp[first];
  double expected = span / (1000.0 / 60) + 1;
  printf("%d presses of %s over %.0f ms; captured %d frames; the window changed from %.0f to %.0f ms after the first press\n",
         presses, key, seconds * 1e3, n, stamp[first] - start, stamp[last] - start);
  printf("moving: %.0f ms, %d changed frames of %.0f a 60 Hz display could show (%.1f%% not shown)\n", span, changed, expected,
         100.0 * (1 - changed / expected));
  printf("gaps between changed frames over 25 ms: %d; longest %.1f ms; longest gap between captured frames %.1f ms\n", late,
         longest, captured_gap);
  summary("press to next changed frame", latency, answered);
  return 0;
}

// Capture rate on an idle window, to see how the compositor paces frames.
static int cmd_rate(int frames, int ignore_damage) {
  double *gap = calloc(frames, sizeof *gap), prev = 0;
  int n = 0;
  for (int i = 0; i < frames; i++) {
    start_capture(ignore_damage);
    if (finish_capture(3000)) { printf("frame %d: none within 3 s\n", i); break; }
    if (i) gap[n++] = cap.ready_ms - prev;
    prev = cap.ready_ms;
  }
  printf("clock check: last stamp %.1f ms before now (CLOCK_MONOTONIC)\n", now_ms() - cap.ready_ms);
  summary("interval between captured frames", gap, n);
  return 0;
}

int main(int argc, char **argv) {
  if (argc < 3) {
    fprintf(stderr, "usage: perf-probe type <address> <presses> [keys [x y w h]]\n"
                    "       perf-probe scroll <address> <key> <presses_per_s> <seconds> [frames_dir]\n"
                    "       perf-probe rate <address> <frames> <ignore_damage>\n"
                    "       perf-probe shot <address> <dir>\n");
    return 2;
  }
  handle = (uint32_t)(strtoull(argv[2], NULL, 16) & 0xffffffffu);
  display = wl_display_connect(NULL);
  if (!display) die("cannot connect to the Wayland display");
  struct wl_registry *registry = wl_display_get_registry(display);
  wl_registry_add_listener(registry, &registry_listener, NULL);
  wl_display_roundtrip(display);
  if (!shm || !exporter) die("the compositor offers no hyprland_toplevel_export_manager_v1");
  const char *keys_mode = getenv("PERF_PROBE_KEYS");
  if (keys_mode && !strcmp(keys_mode, "virtual")) setup_virtual_keyboard();

  if (!strcmp(argv[1], "type") && argc >= 4) {
    struct area area = { 0, 0, UINT32_MAX / 2, UINT32_MAX / 2 };
    if (argc >= 9) area = (struct area){ atoi(argv[5]), atoi(argv[6]), atoi(argv[7]), atoi(argv[8]) };
    return cmd_type(argv[2], atoi(argv[3]), argc > 4 ? argv[4] : "m,BackSpace", area);
  }
  if (!strcmp(argv[1], "scroll") && argc >= 6)
    return cmd_scroll(argv[2], argv[3], atof(argv[4]), atof(argv[5]), argc > 6 ? argv[6] : NULL);
  if (!strcmp(argv[1], "rate") && argc >= 5) return cmd_rate(atoi(argv[3]), atoi(argv[4]));
  if (!strcmp(argv[1], "shot") && argc >= 4) {
    start_capture(1);
    if (finish_capture(3000)) die("no frame within 3 s");
    write_ppm(argv[3], 0);
    return 0;
  }
  die("unknown command or missing arguments");
}
