// Debug: canvas size and scale under device pixel ratio emulation.
import { createRequire } from "node:module";
const [pptrDir, outDir] = process.argv.slice(2);
const puppeteer = createRequire(pptrDir + "/")("puppeteer-core");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
// Optional third arg: a real device pixel ratio via the layout.css.devPixelsPerPx
// pref, instead of WebDriver viewport emulation.
const realDpr = process.argv[4];
const browser = await puppeteer.launch({
  browser: "firefox", executablePath: "/usr/bin/firefox", headless: true,
  extraPrefsFirefox: realDpr ? { "layout.css.devPixelsPerPx": realDpr } : {},
});
try {
  const cases = realDpr ? [[`pref-dpr${realDpr}`, { width: 390, height: 844 }]] : [
    ["dpr1", { width: 390, height: 844 }],
    ["dpr2", { width: 390, height: 844, deviceScaleFactor: 2 }],
    ["dpr3-mobile", { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true }],
  ];
  for (const [name, vp] of cases) {
    const page = await browser.newPage();
    await page.setViewport(vp);
    await page.goto("http://127.0.0.1:8765/app/");
    await page.waitForFunction(() => performance.getEntriesByName("slint-first-frame").length > 0);
    await pause(500);
    const info = await page.evaluate(() => {
      const c = document.getElementById("canvas");
      const r = c.getBoundingClientRect();
      return { slintScale: JSON.parse(window.spike.spike_state()).scale, dpr: devicePixelRatio, inner: [innerWidth, innerHeight], css: [r.width, r.height], buffer: [c.width, c.height], touch: navigator.maxTouchPoints };
    });
    console.log(name, JSON.stringify(info));
    await page.screenshot({ path: `${outDir}/${name}.png` });
    await page.close();
  }
} finally {
  await browser.close();
}
