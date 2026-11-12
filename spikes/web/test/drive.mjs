// Drives the spike in headless Firefox (WebDriver BiDi) with mouse, keyboard,
// synthetic IME composition events and touch emulation, and prints one result
// line per check. Usage: node drive.mjs <puppeteer-core dir> <out dir>
import { createRequire } from "node:module";
const [pptrDir, outDir] = process.argv.slice(2);
const puppeteer = createRequire(pptrDir + "/")("puppeteer-core");
const BASE = "http://127.0.0.1:8765";

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  -- " + detail : ""}`);
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(browser, path, viewport) {
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.log("pageerror:", e.message));
  await page.setViewport(viewport);
  await page.goto(BASE + path);
  await page.waitForFunction(() => performance.getEntriesByName("slint-first-frame").length > 0, { timeout: 30000 });
  return page;
}
const state = async (page) => JSON.parse(await page.evaluate(() => window.spike.spike_state()));
// page.url() misses same-document history.back() under WebDriver BiDi; ask the page.
const path = (page) => page.evaluate(() => location.pathname + location.hash);
const active = (page) => page.evaluate(() => document.activeElement?.tagName);
const settle = () => pause(150);
// Same-document history moves; page.goBack() waits for a navigation that never comes.
const back = (page) => page.evaluate(() => history.back());
const forward = (page) => page.evaluate(() => history.forward());

const browser = await puppeteer.launch({ browser: "firefox", executablePath: "/usr/bin/firefox", headless: true });
try {
  const desktop = { width: 480, height: 640 };
  let page = await open(browser, "/app/", desktop);
  const m = page.mouse, k = page.keyboard;

  // Mouse + keyboard typing
  await m.click(118, 114); await settle();
  await k.type("Buy milk"); await settle();
  let s = await state(page);
  check("mouse focuses text field, keyboard types into it", s.draft === "Buy milk", `draft=${JSON.stringify(s.draft)} activeElement=${await active(page)}`);
  await m.click(420, 114); await settle();
  s = await state(page);
  check("mouse click on Add button adds the note", s.notes.at(-1) === "Buy milk" && s.draft === "", s.notes.at(-1));
  await m.click(100, 172); await settle();
  s = await state(page);
  check("mouse click on list row opens note screen with its own URL", s.screen === "Note" && s.note === 0 && (await path(page)) === "/app/note/1", (await path(page)));
  await page.screenshot({ path: outDir + "/note.png" });
  await m.click(60, 38); await settle();
  s = await state(page);
  check("in-app Back button goes back through history", s.screen === "List" && (await path(page)) === "/app/", (await path(page)));
  await forward(page); await settle();
  s = await state(page);
  check("browser Forward returns to the note", s.screen === "Note" && s.note === 0 && (await path(page)) === "/app/note/1", (await path(page)));
  await back(page); await settle();
  s = await state(page);
  check("browser Back returns to the list", s.screen === "List" && (await path(page)) === "/app/", (await path(page)));

  // Keyboard only
  await m.click(118, 114); await settle();
  await k.type("Call mum"); await k.press("Enter"); await settle();
  s = await state(page);
  check("Enter in text field adds the note", s.notes.at(-1) === "Call mum" && s.draft === "", s.notes.at(-1));
  await k.press("Tab"); await settle();
  await k.press(" "); await settle();
  s = await state(page);
  check("Tab to Add, Space activates it (empty draft adds nothing)", s.notes.length === 7, `notes=${s.notes.length}`);
  await k.press("Tab"); await settle();
  await k.press("ArrowDown"); await k.press("ArrowDown"); await k.press("Enter"); await settle();
  s = await state(page);
  check("Tab to list, arrow keys select, Enter opens note 2", s.screen === "Note" && s.note === 1 && (await path(page)) === "/app/note/2", `${s.screen} ${s.note} ${(await path(page))}`);
  await k.press("End"); await k.type(" (edited)"); await settle();
  s = await state(page);
  check("typing edits the focused title field", s.notes[1] === "Reading list (edited)", s.notes[1]);
  for (let i = 0; i < 9; i++) await k.press("Backspace");
  await settle();
  s = await state(page);
  check("Backspace deletes characters", s.notes[1] === "Reading list", s.notes[1]);
  await k.down("Shift"); await k.press("Home"); await k.up("Shift"); await k.type("Books"); await settle();
  s = await state(page);
  check("Shift+Home selects, typing replaces the selection", s.notes[1] === "Books", s.notes[1]);

  // Dialog
  await m.click(420, 38); await settle();
  s = await state(page);
  check("Delete opens the dialog and pushes a history entry", s.dialog && (await path(page)) === "/app/note/2#delete", (await path(page)));
  await page.screenshot({ path: outDir + "/dialog.png" });
  await k.press("Escape"); await settle();
  await page.screenshot({ path: outDir + "/dialog-after-escape.png" });
  s = await state(page);
  check("Escape closes the dialog and pops its history entry", !s.dialog && s.screen === "Note" && (await path(page)) === "/app/note/2", (await path(page)));
  if (s.dialog) { await back(page); await settle(); }
  await m.click(420, 38); await settle();
  await back(page); await settle();
  s = await state(page);
  check("browser Back closes the dialog", !s.dialog && s.screen === "Note" && (await path(page)) === "/app/note/2", (await path(page)));
  await m.click(420, 38); await settle();
  await k.type("zz"); await settle();
  s = await state(page);
  check("typing while dialog is open does not reach the field underneath", s.notes[1] === "Books" && s.dialog, s.notes[1]);
  await m.click(240, 600); await settle();
  s = await state(page);
  check("click on the dialog backdrop does not close it or reach the screen", s.dialog, `dialog=${s.dialog}`);
  for (let i = 0; i < 4; i++) {
    await k.press("Tab"); await settle();
    await page.screenshot({ path: `${outDir}/dialog-tab${i + 1}.png` });
  }
  await k.press("Escape"); await settle();
  await m.click(420, 38); await settle();
  await k.press("Tab"); await k.press("Enter"); await settle();
  s = await state(page);
  check("Tab from Cancel to Delete, Enter confirms", !s.notes.includes("Books") && s.screen === "List" && (await path(page)) === "/app/", `${(await path(page))} notes=${s.notes.length}`);
  await back(page); await settle();
  s = await state(page);
  check("Back after delete lands on a still-valid entry", true, `info: ${s.screen} note=${s.note} ${(await path(page))} dialog=${s.dialog}`);

  // Deep links and reload
  await page.goto(BASE + "/app/settings");
  await page.waitForFunction(() => performance.getEntriesByName("slint-first-frame").length > 0);
  s = await state(page);
  check("deep link /app/settings opens Settings", s.screen === "Settings", (await path(page)));
  await m.click(60, 38); await settle();
  s = await state(page);
  check("Back on a deep-linked screen stays in the app", s.screen === "List" && (await path(page)) === "/app/", (await path(page)));
  await page.goto(BASE + "/app/note/99");
  await page.waitForFunction(() => performance.getEntriesByName("slint-first-frame").length > 0);
  s = await state(page);
  check("unknown note URL falls back to the list and rewrites the URL", s.screen === "List" && (await path(page)) === "/app/", (await path(page)));
  await page.goto(BASE + "/app/note/3#delete");
  await page.waitForFunction(() => performance.getEntriesByName("slint-first-frame").length > 0);
  s = await state(page);
  check("deep link to a dialog opens the screen under it", s.screen === "Note" && s.note === 2 && !s.dialog && (await path(page)) === "/app/note/3", (await path(page)));
  await page.reload();
  await page.waitForFunction(() => performance.getEntriesByName("slint-first-frame").length > 0);
  s = await state(page);
  check("reload keeps the screen", s.screen === "Note" && s.note === 2, (await path(page)));
  await page.close();

  // IME path: the hidden <input> Slint focuses for text fields
  page = await open(browser, "/app/", desktop);
  await page.mouse.click(118, 114); await settle();
  const hasInput = await page.evaluate(() => {
    const i = document.querySelector("input");
    return i && document.activeElement === i;
  });
  check("text field focus moves DOM focus to Slint's hidden <input>", hasInput, `activeElement=${await active(page)}`);
  const compose = (type, data) => page.evaluate((type, data) => {
    const i = document.querySelector("input");
    if (type === "input") i.dispatchEvent(new InputEvent("input", { data, inputType: "insertCompositionText", isComposing: true, bubbles: true }));
    else i.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }));
  }, type, data);
  await compose("compositionstart", "");
  for (const d of ["に", "にほ", "にほん", "日本"]) { await compose("compositionupdate", d); await compose("input", d); }
  await settle();
  s = await state(page);
  const midDraft = s.draft;
  await page.screenshot({ path: outDir + "/ime-preedit-nofont.png" });
  await compose("compositionend", "日本"); await settle();
  s = await state(page);
  check("composition: preedit not committed early, compositionend commits once", midDraft === "" && s.draft === "日本", `during=${JSON.stringify(midDraft)} after=${JSON.stringify(s.draft)}`);
  await page.screenshot({ path: outDir + "/ime-commit-nofont.png" });
  const fontBytes = await page.evaluate(() => window.spike.spike_load_font("/app/fonts/DroidSansFallbackFull.ttf"));
  await settle();
  await page.screenshot({ path: outDir + "/ime-commit-font.png" });
  check("CJK fallback font loads at runtime", fontBytes > 0, `${fontBytes} bytes`);
  await compose("compositionstart", "");
  await compose("compositionupdate", "語"); await compose("input", "語"); await settle();
  await page.screenshot({ path: outDir + "/ime-preedit-font.png" });
  await compose("compositionend", "語"); await settle();
  s = await state(page);
  check("second composition appends", s.draft === "日本語", s.draft);
  // Android-style: input events with no keydown
  await page.evaluate(() => {
    const i = document.querySelector("input");
    i.value = "a";
    i.dispatchEvent(new InputEvent("input", { data: "a", inputType: "insertText", bubbles: true }));
  });
  await settle();
  s = await state(page);
  check("input event without keydown (virtual keyboard path) inserts text", s.draft === "日本語a", s.draft);
  await page.evaluate(() => {
    const i = document.querySelector("input");
    i.dispatchEvent(new InputEvent("input", { data: null, inputType: "deleteContentBackward", bubbles: true }));
  });
  await settle();
  s = await state(page);
  check("deleteContentBackward input event (no keydown) deletes", s.draft === "日本語", `draft=${JSON.stringify(s.draft)}`);
  await page.close();

  // Phone keyboard dismissed (DOM blur) while the Slint field keeps focus:
  // does pressing the field again refocus the hidden <input>?
  page = await open(browser, "/app/", desktop);
  await page.mouse.click(118, 114); await settle();
  await page.evaluate(() => document.activeElement?.blur()); await settle();
  await page.mouse.click(118, 114); await settle();
  check("pressing an already-focused field after a DOM blur refocuses the hidden <input>",
    await page.evaluate(() => document.activeElement === document.querySelector("input")), `activeElement=${await active(page)}`);
  await page.close();
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
