// Loads a page in an old desktop Chromium at a Supernote Nomad's screen size,
// prints what that engine supports and saves two screenshots: as rendered,
// and in grey with 16 levels like the e-ink panel.
//
//   node script/eink/old-chromium.mjs <major> [--url <url>] [--size 749x998]
//        [--dpr 1.875] [--wait 4000] [--out <dir>] [--session] [--eink]
//
// <major> is the Chromium version the device's WebView is assumed to have,
// e.g. 111. The build comes from the Chromium snapshot bucket (the commit
// that the milestone branched from) and is kept in
// ~/.cache/aquamarine-eink/chromium/<major>-<position>/.
//
// --size is in CSS px and --dpr is the device pixel ratio; the defaults are
// the Nomad's (nomad.mjs): its 1404 x 1872 panel at density 300. --session puts
// the session saved by `node script/drive.mjs seed` into localStorage before
// the page loads, for a local build served next to script/drive-server.
// --eink turns on the e-ink look and motion off (src/eink.ts) the same way.
// Run it under a memory cap, see README.md.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { NOMAD } from "./nomad.mjs";

function fail(message) {
  console.error(`old-chromium: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const major = Number(args[0]);
if (!Number.isInteger(major) || major < 60) fail("usage: old-chromium.mjs <major> [--url <url>] [--size WxH] [--dpr N] [--wait ms] [--out dir] [--session]");
const option = (name, fallback) => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : args[at + 1];
};
const url = option("--url", "https://is.underwhelm.ing/");
const [width, height] = option("--size", `${NOMAD.width}x${NOMAD.height}`).split("x").map(Number);
const dpr = Number(option("--dpr", String(NOMAD.deviceScaleFactor)));
const wait = Number(option("--wait", "4000"));
const out = option("--out", join(tmpdir(), `eink-${major}`));
const useSession = args.includes("--session");

const cache = join(homedir(), ".cache/aquamarine-eink/chromium");
const BUCKET = "https://www.googleapis.com/storage/v1/b/chromium-browser-snapshots/o";

// curl, not fetch: Node's fetch gives up on Google hosts when IPv6 is unreachable.
async function json(href) {
  try {
    return JSON.parse(execFileSync("curl", ["-fsS", "--retry", "3", "--retry-all-errors", "--max-time", "30", href], { encoding: "utf8" }));
  } catch (error) {
    fail(`${href}: ${error.message}`);
  }
}

// Not every commit has a snapshot, so take the nearest one at or before the
// branch point.
async function snapshotFor(position) {
  const digits = String(position);
  for (let cut = digits.length - 2; cut > 2; cut--) {
    const listing = await json(`${BUCKET}?delimiter=/&fields=prefixes&prefix=Linux_x64/${digits.slice(0, cut)}`);
    const found = (listing.prefixes ?? [])
      .map((p) => Number(p.split("/")[1]))
      .filter((n) => String(n).length === digits.length && n <= position)
      .sort((a, b) => b - a);
    if (found.length) return found[0];
  }
  fail(`no snapshot found at or before ${position}`);
}

async function install() {
  const milestones = await json("https://chromiumdash.appspot.com/fetch_milestones?only_branched=true");
  const milestone = milestones.find((m) => m.milestone === major);
  if (!milestone) fail(`chromiumdash has no milestone ${major}`);
  const position = await snapshotFor(milestone.chromium_main_branch_position);
  const dir = join(cache, `${major}-${position}`);
  const binary = join(dir, "chrome-linux/chrome");
  if (existsSync(binary)) return binary;
  mkdirSync(dir, { recursive: true });
  const zip = join(dir, "chrome-linux.zip");
  console.log(`downloading Chromium ${major} (snapshot ${position})`);
  execFileSync("curl", ["-fsSL", "--retry", "3", "--retry-all-errors", "-o", zip, `https://storage.googleapis.com/chromium-browser-snapshots/Linux_x64/${position}/chrome-linux.zip`], { stdio: "inherit" });
  execFileSync("unzip", ["-q", zip, "-d", dir]);
  rmSync(zip);
  return binary;
}

// A minimal DevTools protocol client: one socket to the page target.
function connect(wsUrl) {
  const socket = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const listeners = [];
  socket.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
      else resolve(msg.result);
    } else if (msg.method) {
      for (const listener of listeners) listener(msg);
    }
  });
  const ready = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", reject);
  });
  return {
    ready,
    send(method, params = {}) {
      const msgId = ++id;
      socket.send(JSON.stringify({ id: msgId, method, params }));
      return new Promise((resolve, reject) => pending.set(msgId, { resolve, reject }));
    },
    on(listener) { listeners.push(listener); },
    close() { socket.close(); }
  };
}

const binary = await install();
const profile = mkdtempSync(join(tmpdir(), "eink-chromium-"));
const chrome = spawn(binary, [
  "--headless",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--mute-audio",
  `--user-data-dir=${profile}`,
  "--remote-debugging-port=0",
  `--window-size=${width},${height}`,
  // The device scale is applied as zoom, as the Nomad's WebView does
  // (getComputedStyle(html).zoom is 1.875 there). Emulating it over CDP
  // instead hid an SVG scaling bug that only shows this way.
  `--force-device-scale-factor=${dpr}`,
  "about:blank"
], { stdio: ["ignore", "ignore", "pipe"] });
let chromeLog = "";
chrome.stderr.on("data", (chunk) => { chromeLog += chunk; });

let exitCode = 0;
try {
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  if (!existsSync(portFile)) throw new Error(`Chromium did not start:\n${chromeLog.slice(-2000)}`);
  const port = readFileSync(portFile, "utf8").split("\n")[0];
  const targets = await json(`http://127.0.0.1:${port}/json/list`);
  const page = targets.find((t) => t.type === "page");
  const cdp = connect(page.webSocketDebuggerUrl);
  await cdp.ready;

  const errors = [];
  cdp.on((msg) => {
    if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params.exceptionDetails;
      errors.push(`page error: ${d.exception?.description?.split("\n")[0] ?? d.text}`);
    } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
      errors.push(`console error: ${msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
    } else if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") {
      errors.push(`log: ${msg.params.entry.text} ${msg.params.entry.url ?? ""}`.trim());
    }
  });
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("Page.enable");

  const { product } = await cdp.send("Browser.getVersion");
  const version = product.split("/")[1];
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: true, screenWidth: width, screenHeight: height });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  // The shape of an Android System WebView user agent ("wv"), Android 11 as on Chauvet.
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent: `Mozilla/5.0 (Linux; Android 11; Nomad; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/${version} Mobile Safari/537.36`,
    platform: "Linux armv8l"
  });
  if (args.includes("--eink")) {
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `try { localStorage.setItem("aquamarine.eink-look", "eink"); localStorage.setItem("aquamarine.motion", "off"); } catch (e) {}`
    });
  }
  if (useSession) {
    const session = JSON.parse(readFileSync(join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "aquamarine-drive/session.json"), "utf8"));
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `try { localStorage.setItem("server", ${JSON.stringify(session.server)}); localStorage.setItem("token", ${JSON.stringify(session.token)}); localStorage.setItem("account", ${JSON.stringify(session.account)}); } catch (e) {}`
    });
  }

  const loaded = new Promise((resolve) => cdp.on((msg) => { if (msg.method === "Page.loadEventFired") resolve(); }));
  await cdp.send("Page.navigate", { url });
  await Promise.race([loaded, sleep(30000)]);
  await sleep(wait);

  const probe = await cdp.send("Runtime.evaluate", {
    returnByValue: true,
    expression: `(() => {
      const supports = {
        "color-mix()": CSS.supports("color", "color-mix(in srgb, red, blue)"),
        ":has()": CSS.supports("selector(:has(a))"),
        "@container": CSS.supports("container-type: inline-size"),
        "dvh": CSS.supports("height: 100dvh"),
        "field-sizing": CSS.supports("field-sizing: content"),
        "structuredClone": typeof structuredClone === "function",
        "Object.hasOwn": typeof Object.hasOwn === "function",
        "Array.prototype.at": typeof [].at === "function"
      };
      const media = {};
      for (const q of ["(hover: none)", "(any-hover: hover)", "(pointer: coarse)", "(update: slow)", "(monochrome)", "(prefers-reduced-motion: reduce)"]) media[q] = matchMedia(q).matches;
      const app = document.querySelector("#app");
      return {
        userAgent: navigator.userAgent,
        viewport: innerWidth + " x " + innerHeight + " @ " + devicePixelRatio,
        supports,
        media,
        appChildren: app ? app.children.length : null,
        animations: document.getAnimations().length,
        text: document.body ? document.body.innerText.replace(/\\s+/g, " ").trim().slice(0, 300) : ""
      };
    })()`
  });
  const report = probe.result.value;
  mkdirSync(out, { recursive: true });
  const shot = async (name) => {
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, name), Buffer.from(data, "base64"));
  };
  await shot("color.png");

  // Grey, then 16 flat levels: the Nomad's panel shows 16 greys.
  const levels = Array.from({ length: 16 }, (_, i) => (i / 15).toFixed(4)).join(" ");
  await cdp.send("Runtime.evaluate", {
    expression: `(() => {
      const ns = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      svg.setAttribute("width", "0"); svg.setAttribute("height", "0");
      svg.style.position = "absolute";
      svg.innerHTML = '<filter id="eink-16" color-interpolation-filters="sRGB"><feColorMatrix type="saturate" values="0"/><feComponentTransfer>' +
        ["R", "G", "B"].map((c) => '<feFunc' + c + ' type="discrete" tableValues="${levels}"/>').join("") +
        '</feComponentTransfer></filter>';
      document.body.appendChild(svg);
      document.documentElement.style.filter = "url(#eink-16)";
    })()`
  });
  await sleep(300);
  await shot("eink.png");

  console.log(`Chromium ${version} at ${url}`);
  console.log(JSON.stringify(report, null, 2));
  console.log(errors.length ? errors.join("\n") : "no page errors");
  console.log(`screenshots: ${join(out, "color.png")} ${join(out, "eink.png")}`);
  await cdp.send("Browser.close").catch(() => {});
  cdp.close();
} catch (error) {
  console.error(`old-chromium: ${error.message}`);
  exitCode = 1;
} finally {
  if (chrome.exitCode === null) chrome.kill();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}
process.exit(exitCode);
