// Times a reload of the web app in headless Chromium against a server the
// caller started (COLD_URL, COLD_TOKEN, COLD_ACCOUNT): when the page, the
// scripts, the WebAssembly, IndexedDB, each API call, the calendar widget's
// events, "Synced" in the status bar, the People tab's frame, its sidebar
// entry ("icons") and its tab title ("title") each arrive.
//
//   node script/cold-load.mjs setup <profile dir>
//   node script/cold-load.mjs <hard|reload> <profile dir> [--latency ms] [--label text] [--between cmd] [--settle ms] [--down Mbit/s]
//
// setup installs People in the profile and opens a People tab beside a
// calendar widget. hard is Chrome's Shift+Reload (no HTTP cache, no service
// worker); reload is a plain reload. Prints one JSON line per run.
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";

const [mode, profile] = process.argv.slice(2);
const opt = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const url = process.env.COLD_URL, token = process.env.COLD_TOKEN, account = process.env.COLD_ACCOUNT;
const appUrl = `${url}/${account}/app`;
const latency = Number(opt("latency", "0"));

const api = async (method, path, body) => {
  const res = await fetch(`${url}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "X-Aquamarine-Account": account, "Content-Type": "application/json", Accept: "application/json" },
    body: body && JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
};

// Runs in the top page from its first script on.
function probe() {
  if (window.top !== window) return;
  const t0 = performance.timeOrigin;
  const m = (window.__cold = { marks: {}, log: [] });
  const mark = (k) => { if (!(k in m.marks)) m.marks[k] = Math.round(performance.now()); };
  const open = indexedDB.open.bind(indexedDB);
  indexedDB.open = (...a) => {
    const at = Math.round(performance.now());
    const r = open(...a);
    r.addEventListener("success", () => m.log.push(["idb", a[0], at, Math.round(performance.now())]));
    return r;
  };
  for (const name of ["instantiateStreaming", "instantiate"]) {
    const real = WebAssembly[name].bind(WebAssembly);
    WebAssembly[name] = (...a) => {
      const at = Math.round(performance.now());
      return real(...a).then((x) => { m.log.push(["wasm", name, at, Math.round(performance.now())]); return x; });
    };
  }
  const textOf = (sel) => [...document.querySelectorAll(sel)].map((e) => e.textContent).join(" ");
  const tick = () => {
    if (document.querySelector(".app .workspace")) mark("shell");
    if (document.querySelector(".leaf-body .cal-widget .busy")) mark("calendar");
    if (/Cold event/.test(textOf(".leaf-body .widget-body.screen"))) mark("calScreen");
    if (/Synced/.test(textOf(".app"))) mark("synced");
    const frame = document.querySelector(".workspace .main .ext-frame-slot iframe");
    const people = !!frame && frame.clientHeight > 40 && !document.querySelector(".workspace .main .ext-loading");
    if (people) mark("people");
    const icons = !!document.querySelector("nav[aria-labelledby='side-extensions'] a[href*='ext/people']");
    const title = /People/.test(textOf(".workspace [role='tab'][aria-selected='true'] .label"));
    if (icons) mark("icons");
    if (title) mark("title");
    // Each time the icons, the title or the People view come or go, so a
    // gap after they first drew shows up.
    const shown = `${icons ? "I" : "-"}${title ? "T" : "-"}${people ? "P" : "-"}`;
    if (shown !== m.shown) { m.shown = shown; m.log.push(["shown", shown, Math.round(performance.now())]); }
    if (!("done" in m.marks) && ["shell", "calendar", "calScreen", "synced", "people", "icons", "title"].every((k) => k in m.marks)) mark("done");
  };
  setInterval(tick, 20);
  void t0;
}

async function launch() {
  const context = await chromium.launchPersistentContext(profile, { headless: true, viewport: { width: 1440, height: 900 } });
  // The app page takes a bearer token as sign-in.
  await context.setExtraHTTPHeaders({ authorization: `Bearer ${token}` });
  await context.addInitScript(probe);
  return context;
}

async function setup() {
  const context = await launch();
  const page = context.pages()[0] || await context.newPage();
  await page.goto(`${appUrl}#/settings/extensions`);
  const link = page.locator("nav[aria-labelledby='side-extensions'] a", { hasText: "People" });
  if (!(await link.waitFor({ timeout: 10000 }).then(() => true, () => false))) {
    const row = page.locator(".row").filter({ hasText: "A People tab" });
    await row.getByRole("button", { name: "Install", exact: true }).click({ timeout: 60000 });
    await page.getByRole("dialog").getByRole("button", { name: "Install", exact: true }).click();
    await link.waitFor({ timeout: 30000 });
  }
  const route = (await link.getAttribute("href")).replace(/^#\/?/, "");
  const today = new Date().toISOString().slice(0, 10);
  await api("POST", "/calendar_events", { title: "Cold event", starts_at: `${today}T10:00:00Z`, ends_at: `${today}T11:00:00Z` });
  await api("PATCH", "/me", { preferences: { layout: { tabs: [{ route }], active: 0, root: { type: "split", dir: "row", sizes: [800, 500], children: [{ type: "main" }, { type: "split", dir: "col", sizes: [1, 1], children: [
    { type: "leaf", widgets: [{ kind: "calendar" }], active: 0 },
    { type: "leaf", widgets: [{ kind: "screen", route: "calendar" }], active: 0 }
  ] }] } } } });
  await page.goto(`${appUrl}#/${route}`);
  await page.reload();
  await page.waitForFunction(() => window.__cold?.marks.done != null, null, { timeout: 60000 }).catch(() => {});
  await page.screenshot({ path: `${profile}.png` });
  console.log(JSON.stringify({ route, marks: await page.evaluate(() => window.__cold.marks) }));
  await context.close();
}

async function measure() {
  const context = await launch();
  const page = context.pages()[0] || await context.newPage();
  // Settle on the current build first, so the run reloads a page that has
  // been open, as a person's tab is.
  await page.goto(`${appUrl}#/ext/people/people`);
  await page.waitForFunction(() => window.__cold?.marks.done != null, null, { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(1500);
  // --between runs a shell command here, such as a rebuild that stands in
  // for a deploy while the page is open.
  if (opt("between")) execFileSync("sh", ["-c", opt("between")], { stdio: ["ignore", "ignore", "inherit"] });
  const cdp = await context.newCDPSession(page);
  if (latency) {
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency, downloadThroughput: Number(opt("down", "50")) * 1e6 / 8, uploadThroughput: 20e6 / 8 });
  }
  const requests = [];
  const started = Date.now();
  page.on("requestfinished", async (r) => {
    const t = r.timing();
    const path = new URL(r.url()).pathname;
    requests.push([path.replace(/^\/client\/assets\//, "").replace(/-[\w-]{8}\.(js|css|wasm)$/, ".$1"), Math.round(t.startTime - started), Math.round(t.responseEnd + t.startTime - started), r.frame() === page.mainFrame() ? "" : "frame"]);
  });
  if (mode === "hard") await cdp.send("Page.reload", { ignoreCache: true });
  else await page.reload({ waitUntil: "commit" });
  await page.waitForFunction(() => window.__cold?.marks.done != null, null, { timeout: 90000 }).catch(() => {});
  // --settle keeps watching after everything drew, for an extension update
  // that swaps the running copy a little later.
  await page.waitForTimeout(Number(opt("settle", "500")));
  const result = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    const res = performance.getEntriesByType("resource").map((r) => [r.name.replace(location.origin, "").replace(/^\/client\/assets\//, ""), Math.round(r.startTime), Math.round(r.responseEnd)]);
    const fcp = performance.getEntriesByName("first-contentful-paint")[0];
    return { html: Math.round(nav.responseEnd), dcl: Math.round(nav.domContentLoadedEventEnd), fcp: fcp && Math.round(fcp.startTime), marks: window.__cold.marks, log: window.__cold.log, res };
  });
  const pick = (re) => result.res.filter(([n]) => re.test(n));
  const span = (list) => list.length ? [Math.min(...list.map((r) => r[1])), Math.max(...list.map((r) => r[2]))] : null;
  const summary = {
    label: opt("label", mode), html: result.html, fcp: result.fcp, dcl: result.dcl,
    indexJs: span(pick(/^index-[^/]*\.js$/)), js: span(pick(/\.js(\?|$)/)), wasm: span(pick(/\.wasm$/)),
    ...result.marks,
    idb: result.log.filter((l) => l[0] === "idb").map((l) => `${l[1]} ${l[2]}-${l[3]}`),
    wasmCompile: result.log.filter((l) => l[0] === "wasm").map((l) => `${l[2]}-${l[3]}`),
    shown: result.log.filter((l) => l[0] === "shown").map((l) => `${l[1]} ${l[2]}`),
    api: result.res.filter(([n]) => n.startsWith("/api/")).map(([n, s, e]) => `${n.replace(/\?.*/, "")} ${s}-${e}`),
    ext: result.res.filter(([n]) => /extension|community|manifest/.test(n)).map(([n, s, e]) => `${n} ${s}-${e}`),
    frames: requests.filter((r) => r[3]).map((r) => `${r[0]} ${r[1]}-${r[2]}`)
  };
  console.log(JSON.stringify(summary));
  await context.close();
}

if (mode === "setup") await setup();
else await measure();
