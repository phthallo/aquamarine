// Shoots the main screens in every theme preset, light and dark where the
// preset has both, plus e-ink, at a desktop and a phone size, and checks
// contrast where the tokens land. Runs against script/drive-server.
//
//   node script/keys-sweep.mjs seed
//   node script/keys-sweep.mjs [--out dir] [--only id,id] [--sizes desktop,phone] [--screens today,note]
//
// seed makes a workspace of its own with the coursework starter set through
// `drive.mjs seed`, kept apart
// from drive.mjs's session, because the sweep rewrites the member's theme
// preferences. Writes <out>/<preset>-<scheme>-<size>-<screen>.png, one
// contact sheet per preset and scheme (<out>/sheets/), index.html with the
// grid of shots and contrast.txt. Exits 1 on a contrast failure.
//
// Contrast, in each page:
// - the pairs of script/keys-pairs.mjs, on the colours the page computes for
//   those tokens;
// - every visible text element against its effective ground (the first
//   opaque background up the tree, alpha composited), 4.5:1, or 3:1 for
//   large text;
// - the focus outline of the first controls the Tab key reaches against the
//   ground around them, 3:1.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NOMAD } from "./eink/nomad.mjs";
import { PAIRS } from "./keys-pairs.mjs";

const app = fileURLToPath(new URL("..", import.meta.url));
const state = process.env.XDG_STATE_HOME || join(homedir(), ".local/state");
const driveState = join(state, "aquamarine-drive");
const stateHome = join(state, "aquamarine-keys-sweep");
const sessionFile = join(stateHome, "aquamarine-drive", "session.json");
const databaseFile = join(driveState, "database");
if (!process.env.AQUAMARINE_DRIVE_DATABASE && !existsSync(databaseFile)) {
  console.error(`keys-sweep: ${databaseFile} is missing: start script/drive-server with the same XDG_STATE_HOME`);
  process.exit(1);
}
const database = process.env.AQUAMARINE_DRIVE_DATABASE || readFileSync(databaseFile, "utf8").trim();
const args = process.argv.slice(2);
if (args[0] === "seed") {
  execFileSync(process.execPath, [join(app, "script/drive.mjs"), "seed", "--set", "coursework"], { stdio: "inherit", env: { ...process.env, XDG_STATE_HOME: stateHome, AQUAMARINE_DRIVE_DATABASE: database } });
  process.exit(0);
}
if (!existsSync(sessionFile)) {
  console.error("keys-sweep: no session: run `node script/keys-sweep.mjs seed` with script/drive-server running");
  process.exit(1);
}
const session = JSON.parse(readFileSync(sessionFile, "utf8"));
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? fallback : args[i + 1];
};
const list = (name, fallback) => opt(name, null)?.split(",") ?? fallback;
const out = opt("out", join(homedir(), ".cache/aquamarine-keys/sweep"));
mkdirSync(join(out, "sheets"), { recursive: true });

const SIZES = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
};
const EINK_SIZES = {
  landscape: { viewport: { width: NOMAD.height, height: NOMAD.width } },
  portrait: { viewport: { width: NOMAD.width, height: NOMAD.height }, hasTouch: true, isMobile: true }
};
const SCREENS = ["today", "note", "lists", "calendar", "settings"];

function setPrefs(prefs) {
  const json = JSON.stringify(prefs).replaceAll("'", "''");
  execFileSync("podman", ["exec", "-i", "aquamarine-pg", "psql", "-U", "aquamarine", "-d", database, "-v", "ON_ERROR_STOP=1", "-tA"], {
    input: `UPDATE memberships SET preferences = COALESCE(preferences, '{}'::jsonb) || '${json}'::jsonb WHERE account_id = '${session.account}';`,
    stdio: ["pipe", "ignore", "inherit"]
  });
}

async function get(path) {
  const r = await fetch(`${session.server}/api/v1${path}`, { headers: { Accept: "application/json", Authorization: `Bearer ${session.token}`, "X-Aquamarine-Account": session.account } });
  if (!r.ok) throw new Error(`GET ${path}: ${r.status}`);
  return r.json();
}

// The starter set's welcome note, which has headings, a list and links.
async function noteRoute() {
  const list = await get("/pages");
  const page = list.find((p) => p.title === "Start here") || list.find((p) => p.kind !== "folder" && p.title) || list[0];
  return page ? `page/${page.id}` : "today";
}

const parse = (c) => {
  let m = /rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+%?))?\)/.exec(c);
  if (m) return [+m[1], +m[2], +m[3], m[4] == null ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : +m[4]];
  m = /color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.]+%?))?\)/.exec(c);
  if (m) return [m[1] * 255, m[2] * 255, m[3] * 255, m[4] == null ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : +m[4]];
  return null;
};
const lum = ([r, g, b]) => {
  const ch = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
};
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

// Runs in the page: the computed colour of each token, and each visible
// text element's colour over its effective ground.
function readPage(tokens) {
  const probe = document.createElement("i");
  // No transition, or the colour read is the one it moves from.
  probe.style.cssText = "position:absolute;width:0;height:0;visibility:hidden;transition:none";
  document.body.append(probe);
  const colours = {};
  for (const t of tokens) {
    probe.style.color = "";
    probe.style.color = `var(--${t})`;
    colours[t] = getComputedStyle(probe).color;
  }
  probe.remove();
  const rgba = (c) => {
    let m = /rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?\)/.exec(c);
    if (m) return [+m[1], +m[2], +m[3], m[4] == null ? 1 : +m[4]];
    m = /color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.]+))?\)/.exec(c);
    if (m) return [m[1] * 255, m[2] * 255, m[3] * 255, m[4] == null ? 1 : +m[4]];
    return null;
  };
  const over = (top, under) => {
    const a = top[3] + under[3] * (1 - top[3]);
    if (!a) return [0, 0, 0, 0];
    return [0, 1, 2].map((i) => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / a).concat(a);
  };
  // null when an image or gradient lies under the element.
  const ground = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.backgroundImage !== "none") return null;
      const c = rgba(s.backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
    }
    let g = [255, 255, 255, 1];
    if (!layers.length || layers[layers.length - 1][3] < 1) g = rgba(getComputedStyle(document.documentElement).backgroundColor) || g;
    for (const l of layers.reverse()) g = over(l, g);
    return g;
  };
  const describe = (el) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : ""} "${el.textContent.trim().slice(0, 30)}"`;
  const text = [];
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || seen.has(el) || !n.textContent.trim()) continue;
    seen.add(el);
    if (el.closest("[aria-hidden='true'], [hidden], :disabled, [aria-disabled='true'], [data-disabled], iframe, svg, .sr-only, script, style")) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
    const s = getComputedStyle(el);
    if (s.visibility !== "visible") continue;
    let opacity = 1;
    for (let e = el; e; e = e.parentElement) opacity *= +getComputedStyle(e).opacity;
    if (opacity < 0.99) continue;
    const fg = rgba(s.color), bg = ground(el);
    if (!fg || !bg) continue;
    const size = parseFloat(s.fontSize), bold = +s.fontWeight >= 700;
    text.push({ what: describe(el), fg: over(fg, bg), bg, large: size >= 24 || (bold && size >= 18.66) });
  }
  return { colours, text };
}

function focusRing() {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const s = getComputedStyle(el);
  // A text field shows focus with its border, not an outline (spec 2.6).
  const field = el.matches("input:not([type=checkbox], [type=radio], [type=button]), textarea, select, [contenteditable]");
  const ring = field ? s.borderTopColor : s.outlineColor;
  if (!field && (s.outlineStyle === "none" || parseFloat(s.outlineWidth) < 1)) return { what: el.outerHTML.slice(0, 60), none: true };
  // The ground just outside the outline is the parent's.
  let bg = "rgba(0, 0, 0, 0)";
  for (let e = el.parentElement; e; e = e.parentElement) {
    const c = getComputedStyle(e).backgroundColor;
    if (!/rgba\(0, 0, 0, 0\)|transparent/.test(c)) { bg = c; break; }
  }
  return { what: `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || "").trim().slice(0, 30)}"`, outline: ring, bg };
}

async function main() {
  const { createServer } = await import("vite");
  const vite = await createServer({ root: app, logLevel: "error", server: { port: Number(process.env.SWEEP_VITE_PORT) || 0, strictPort: false, host: "127.0.0.1" } });
  await vite.listen();
  const url = vite.resolvedUrls.local[0];
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  const report = [];
  let failures = 0;
  const runs = [];
  try {
    const note = await noteRoute();
    const routes = { today: "today", note, lists: "tasks", calendar: "calendar", settings: "settings/appearance" };
    // The preset list and the preferences each one sets, from the shipping theme.ts and theme_edit.ts.
    const probe = await browser.newPage();
    await probe.goto(url);
    const presets = await probe.evaluate(async () => {
      const [{ PRESETS }, { presetPrefs }] = await Promise.all([import("/src/theme.ts"), import("/src/theme_edit.ts")]);
      return PRESETS.map((p) => ({ id: p.id, base: p.base, prefs: presetPrefs(p) }));
    });
    await probe.close();
    const only = list("only", null);
    for (const p of presets) {
      // Default Light and Dark are Default's own two schemes.
      if (p.id === "default-light" || p.id === "default-dark") continue;
      if (only && !only.includes(p.id)) continue;
      for (const scheme of p.base === "system" ? ["light", "dark"] : [p.base]) runs.push({ name: `${p.id}-${scheme}`, prefs: { ...p.prefs, theme: p.base === "system" ? scheme : p.prefs.theme }, scheme, sizes: SIZES });
    }
    if (!only || only.includes("eink")) runs.push({ name: "eink", prefs: presets.find((p) => p.id === "default").prefs, scheme: "light", sizes: EINK_SIZES, eink: true });
    const sizes = list("sizes", null);
    const screens = list("screens", SCREENS);
    const tokens = [...new Set(PAIRS.flatMap(([, fg, bg]) => [fg, bg]))];
    for (const run of runs) {
      setPrefs({ ...run.prefs, panels: "rounded" });
      const shots = [];
      for (const [sizeName, size] of Object.entries(run.sizes)) {
        if (sizes && !sizes.includes(sizeName) && !run.eink) continue;
        // The seeded workspace is on UTC; another zone adds a notice to Today.
        const context = await browser.newContext({ ...size, colorScheme: run.scheme, reducedMotion: "reduce", timezoneId: "UTC" });
        await context.route("**/api/v1/live", (route) => route.abort());
        await context.addInitScript(([s, eink]) => {
          try {
            localStorage.setItem("server", s.server); localStorage.setItem("token", s.token); localStorage.setItem("account", s.account);
            if (eink) { localStorage.setItem("aquamarine.eink-look", "eink"); localStorage.setItem("aquamarine.motion", "off"); }
          } catch { /* a sandboxed frame */ }
        }, [session, !!run.eink]);
        const page = await context.newPage();
        for (const screen of screens) {
          await page.goto(`${url}#/${routes[screen]}`, { timeout: 120000 });
          await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
          await page.waitForTimeout(1200);
          const file = `${run.name}-${sizeName}-${screen}.png`;
          await page.screenshot({ path: join(out, file) });
          shots.push({ file, size: sizeName, screen });
          const read = await page.evaluate(readPage, tokens);
          const lines = [];
          // The token pairs once per run and size, on the first screen.
          if (screen === screens[0]) {
            for (const [label, fg, bg, need] of PAIRS) {
              const a = parse(read.colours[fg]), b = parse(read.colours[bg]);
              if (!a || !b) { lines.push(`pair ${label}: unreadable ${read.colours[fg]} on ${read.colours[bg]}`); continue; }
              const r = ratio(a, b);
              if (r < need) lines.push(`pair ${label}: ${fg} ${read.colours[fg]} on ${bg} ${read.colours[bg]} ${r.toFixed(2)} < ${need}`);
            }
          }
          for (const t of read.text) {
            const need = t.large ? 3 : 4.5, r = ratio(t.fg, t.bg);
            if (r < need - 0.005) lines.push(`text ${t.what}: ${r.toFixed(2)} < ${need}`);
          }
          // Focus: the first few controls the Tab key reaches.
          await page.locator("body").click({ position: { x: 1, y: 1 } }).catch(() => {});
          for (let i = 0; i < 6; i++) {
            await page.keyboard.press("Tab");
            const f = await page.evaluate(focusRing);
            if (!f) continue;
            if (f.none) { lines.push(`focus ${f.what}: no outline`); continue; }
            const a = parse(f.outline), b = parse(f.bg);
            if (a && b && a[3] > 0 && b[3] > 0 && ratio(a, b) < 3) lines.push(`focus ${f.what}: ${ratio(a, b).toFixed(2)} < 3`);
          }
          await page.keyboard.press("Escape");
          await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
          const unique = [...new Set(lines)];
          failures += unique.length;
          report.push(`${run.name} ${sizeName} ${screen} (${read.text.length} text elements): ${unique.length ? "\n  " + unique.join("\n  ") : "ok"}`);
        }
        await context.close();
      }
      // One contact sheet per run: every shot of the run, scaled to one image.
      const sheet = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
      const isTall = (s) => s.size === "phone" || s.size === "portrait";
      const desk = shots.filter((s) => !isTall(s)), tall = shots.filter(isTall);
      const img = (s, w) => `<figure><img src="data:image/png;base64,${readFileSync(join(out, s.file)).toString("base64")}" style="width:${w}px"><figcaption>${s.size} ${s.screen}</figcaption></figure>`;
      await sheet.setContent(`<style>body{margin:8px;font:12px system-ui;background:#888}div{display:flex;flex-wrap:wrap;gap:6px}figure{margin:0}figcaption{color:#fff}</style>
        <h3 style="margin:0 0 4px;color:#fff">${run.name}</h3><div>${desk.map((s) => img(s, 520)).join("")}</div><div>${tall.map((s) => img(s, 200)).join("")}</div>`);
      await sheet.waitForLoadState("load");
      await sheet.screenshot({ path: join(out, "sheets", `${run.name}.png`), fullPage: true });
      await sheet.close();
      run.shots = shots;
      console.log(`${run.name}: ${shots.length} shots`);
    }
  } finally {
    setPrefs({ theme: "system", accent: "orange", theme_tokens: {}, theme_style: "" });
    await browser.close();
    await vite.close();
  }
  writeFileSync(join(out, "contrast.txt"), report.join("\n") + "\n");
  writeFileSync(join(out, "index.html"), `<!doctype html><meta charset="utf-8"><title>Keys sweep</title>
<style>body{font:13px system-ui;margin:16px}table{border-collapse:collapse}td,th{padding:4px;vertical-align:top;text-align:left}img{width:240px;display:block}td.phone img{width:110px}</style>
<p>${runs.length} runs, ${failures} contrast findings: <a href="contrast.txt">contrast.txt</a></p>
<table>${runs.map((r) => `<tr><th>${r.name}<br><a href="sheets/${r.name}.png">sheet</a></th>${(r.shots || []).map((s) => `<td class="${s.size === "phone" || s.size === "portrait" ? "phone" : ""}"><a href="${s.file}"><img loading="lazy" src="${s.file}"></a>${s.size} ${s.screen}</td>`).join("")}</tr>`).join("\n")}</table>`);
  console.log(`${failures} contrast findings; ${join(out, "index.html")}`);
  if (failures) process.exit(1);
}

await main();
