// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSpeech } from "../src/speech";

const app = vi.hoisted(() => ({ calls: [] as [string, any][], started: () => {} }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class { constructor(public onmessage: (e: unknown) => void) {} },
  invoke: (command: string, args: any) => {
    app.calls.push([command, args]);
    if (command === "speech_status") return Promise.resolve({ supported: true, ready: true, size: 1, downloading: null, failed: null });
    return command === "speech_start" ? new Promise<void>((resolve) => { app.started = resolve; }) : Promise.resolve();
  }
}));

type Pack = "available" | "downloadable" | "downloading" | "unavailable";
interface Browser {
  // On-device language packs, by language. Without it the browser knows
  // neither processLocally nor available().
  packs?: Record<string, Pack>;
  brand?: string;
  vendor?: string;
  language?: string;
  offline?: boolean;
}

const CHROME = { brand: "Google Chrome", vendor: "Google Inc." };
const SAFARI = { vendor: "Apple Computer, Inc." };

// Each start(), with where its audio would go.
let starts: { lang: string; onDevice: boolean }[];
let session: any;
// Whether the browser was asked for its language packs.
let asked: boolean;
// Ends the download that install() began.
let installed: (ok: boolean) => Promise<void>;

const tick = () => new Promise<void>((resolve) => { setTimeout(resolve); });

function browser({ packs, brand, vendor = "", language = "en-AU", offline = false }: Browser) {
  class Recognition {
    lang = ""; continuous = false; interimResults = false;
    onstart?: () => void; onresult?: (e: unknown) => void; onerror?: (e: { error: string }) => void; onend?: () => void;
    aborted = false;
    start() { session = this; starts.push({ lang: this.lang, onDevice: !!packs && (this as any).processLocally === true }); }
    stop() {}
    abort() { this.aborted = true; }
  }
  if (packs) {
    Object.defineProperty(Recognition.prototype, "processLocally", { writable: true, value: false });
    Object.assign(Recognition, {
      available: async ({ langs: [lang] }: { langs: string[] }) => { asked = true; return packs[lang!] ?? "unavailable"; },
      install: ({ langs: [lang] }: { langs: string[] }) => new Promise<boolean>((resolve) => {
        installed = (ok) => { if (ok) packs[lang!] = "available"; resolve(ok); return tick(); };
      })
    });
  }
  vi.stubGlobal("webkitSpeechRecognition", Recognition);
  vi.spyOn(navigator, "vendor", "get").mockReturnValue(vendor);
  vi.spyOn(navigator, "language", "get").mockReturnValue(language);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(!offline);
  Object.defineProperty(navigator, "userAgentData", { configurable: true, value: brand && { brands: [{ brand: "Chromium" }, { brand }] } });
}

const say = (...parts: [string, boolean][]) => session.onresult({ results: parts.map(([transcript, isFinal]) => ({ isFinal, 0: { transcript } })) });

// A "|" in the text is the caret, which is otherwise at its end.
async function open(text = "") {
  const box = { account: "a1", text: text.replace("|", ""), caret: text.indexOf("|") };
  const speech = createSpeech({ account: () => box.account, text: () => box.text, caret: () => (box.caret < 0 ? box.text.length : box.caret), write: (next) => { box.text = next; } });
  await tick();
  const type = (next: string) => { speech.typed(box.text, next); box.text = next; };
  return { box, speech, type };
}

async function listening(text = "") {
  const opened = await open(text);
  opened.speech.toggle();
  await tick();
  session.onstart();
  return opened;
}

const AGREED = "aquamarine.voice.apple.a1";

beforeEach(() => { starts = []; session = null; asked = false; localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); Reflect.deleteProperty(navigator, "userAgentData"); });

describe("where the audio goes", () => {
  it.each<[string, Browser, string | null, { lang: string; onDevice: boolean }[]]>([
    ["a pack for the person's variant", { packs: { "en-AU": "available", "en-US": "available" } }, "Starting", [{ lang: "en-AU", onDevice: true }]],
    ["a pack for the main variant only", { packs: { "en-US": "available" } }, "Starting", [{ lang: "en-US", onDevice: true }]],
    ["a pack to download", { ...CHROME, packs: { "en-US": "downloadable" } }, "English is not downloaded", []],
    ["a pack on its way", { packs: { "en-US": "downloading" } }, "Downloading English", []],
    ["Chrome with no pack for the language", { ...CHROME, packs: {}, language: "cy" }, "Google gets the audio and may send it online", []],
    ["Chrome that doesn't know processLocally", CHROME, "Google gets the audio and may send it online", []],
    ["Safari", SAFARI, "Apple gets the audio and may send it online", []],
    ["Edge with no pack", { packs: {}, brand: "Microsoft Edge" }, null, []],
    ["Chromium that doesn't know processLocally", { brand: "Chromium" }, null, []]
  ])("%s", async (_, as, line, expected) => {
    browser(as);
    const { speech } = await open();
    expect(speech.available()).toBe(line !== null);
    speech.toggle();
    await tick();
    expect(speech.line()).toBe(line ?? "");
    expect(starts).toEqual(expected);
  });

  // The question crashes a Chromium without the speech service behind it.
  it("doesn't ask an unnamed Chromium for its packs", async () => {
    browser({ packs: { "en-US": "available" }, brand: "HeadlessChrome" });
    expect((await open()).speech.available()).toBe(false);
    expect(asked).toBe(false);
  });

  it("asks once for each service and account, and starts only after the answer", async () => {
    browser(CHROME);
    const chrome = await open();
    chrome.speech.toggle();
    chrome.speech.dismiss();
    chrome.speech.toggle();
    expect(chrome.speech.line()).toContain("Google");
    chrome.speech.agree();
    expect(starts).toEqual([{ lang: "en-AU", onDevice: false }]);
    chrome.speech.leave();

    const again = await open();
    again.speech.toggle();
    expect(starts).toHaveLength(2);
    again.speech.leave();

    again.box.account = "a2";
    again.speech.toggle();
    expect(again.speech.line()).toContain("Google");

    // An answer given before it is known who is signed in counts for nobody.
    again.box.account = "";
    again.speech.agree();
    expect(again.speech.line()).toContain("Google");

    browser(SAFARI);
    const safari = await open();
    safari.speech.toggle();
    expect(safari.speech.line()).toContain("Apple");
    expect(starts).toHaveLength(2);
  });

  it("asks before a service takes over from recognition on the device", async () => {
    browser({ ...CHROME, packs: { "en-US": "available" } });
    const { speech } = await listening();
    session.onerror({ error: "language-not-supported" });
    expect(speech.line()).toContain("Google");
    expect(starts).toEqual([{ lang: "en-US", onDevice: true }]);
  });

  it("follows a download through typing and a new box, then listens on the device", async () => {
    browser({ packs: { "en-US": "downloadable" } });
    const first = await open();
    first.speech.toggle();
    await tick();
    void first.speech.download();
    first.type("a");
    expect(first.speech.line()).toBe("Downloading English");
    const { speech } = await open();
    speech.toggle();
    await tick();
    expect(speech.line()).toBe("Downloading English");
    await installed(true);
    expect(speech.line()).toBe("English is downloaded");
    speech.toggle();
    await tick();
    expect(starts).toEqual([{ lang: "en-US", onDevice: true }]);
  });

  it("asks for the pack again on each press", async () => {
    const packs: Record<string, Pack> = { "en-US": "downloading" };
    browser({ packs });
    const { speech } = await open();
    speech.toggle();
    await tick();
    expect(speech.line()).toBe("Downloading English");
    packs["en-US"] = "available";
    speech.toggle();
    await tick();
    expect(starts).toEqual([{ lang: "en-US", onDevice: true }]);
  });

  it("says that a download failed, and can try again", async () => {
    browser({ packs: { "en-US": "downloadable" } });
    const { speech } = await open();
    speech.toggle();
    await tick();
    void speech.download();
    await installed(false);
    expect(speech.line()).toBe("Download failed");
    void speech.download();
    await installed(true);
    expect(speech.line()).toBe("English is downloaded");
  });

  it("starts once when Speak is pressed three times while the pack is looked up", async () => {
    browser({ packs: { "en-US": "available" } });
    const { speech } = await open();
    for (let i = 0; i < 3; i++) speech.toggle();
    await tick();
    expect(starts).toHaveLength(1);
  });
});

describe("a session that fails", () => {
  it.each<[string, Browser, string, boolean]>([
    ["not-allowed", SAFARI, "Microphone access is off", true],
    ["service-not-allowed", SAFARI, "No voice service", true],
    ["service-not-allowed", { packs: { "en-US": "available" } }, "English is not downloaded", true],
    ["network", { ...SAFARI, offline: true }, "Voice needs a connection", true],
    ["network", SAFARI, "No voice service", false]
  ])("%s", async (error, as, line, offered) => {
    browser({ ...as, offline: false });
    localStorage.setItem(AGREED, "agreed");
    const { speech } = await listening();
    if (as.offline) vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    session.onerror({ error });
    expect(speech.line()).toBe(line);
    expect((await open()).speech.available()).toBe(offered);
  });

  it("keeps offering a service that has worked, and tries a refused one again after an update", async () => {
    browser(SAFARI);
    localStorage.setItem(AGREED, "agreed");
    const { speech } = await listening();
    say(["hello", true]);
    session.onerror({ error: "network" });
    expect(speech.line()).toBe("Voice needs a connection");

    localStorage.clear();
    localStorage.setItem(AGREED, "agreed");
    await listening();
    session.onerror({ error: "network" });
    expect((await open()).speech.available()).toBe(false);
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("a newer version");
    expect((await open()).speech.available()).toBe(true);
  });
});

describe("the words", () => {
  beforeEach(() => browser({ packs: { "en-US": "available" } }));

  it.each([
    ["en-AU", "Buy | for Noor", ["oat", "oat milk"], "Buy oat milk for Noor"],
    ["en-AU", "|Noor", ["ask", "ask"], "ask Noor"],
    ["ja-JP", "明日|会議", ["午後", "午後の"], "明日午後の会議"]
  ])("puts words at the caret (%s, %s)", async (language, text, [first, last], expected) => {
    browser({ packs: { "en-US": "available", "ja-JP": "available" }, language });
    const { box } = await listening(text);
    say([first!, false]);
    say([last!, true]);
    expect(box.text).toBe(expected);
  });

  it("replaces the session's words with each result and marks the ones that may change", async () => {
    const { box, speech } = await listening("Friday:");
    say(["the ferry", false]);
    say(["The ferry tickets", true], [" ask her", false]);
    expect(box.text).toBe("Friday: The ferry tickets ask her");
    const { from, to } = speech.unsure()!;
    expect(box.text.slice(from, to).trim()).toBe("ask her");
    say(["The ferry tickets", true], [" ask Noor", true]);
    expect(box.text).toBe("Friday: The ferry tickets ask Noor");
    expect(speech.unsure()).toBeNull();
  });

  it("keeps listening through typing beside the words, and pauses for an edit inside them", async () => {
    const { box, speech, type } = await listening("Buy");
    say(["milk", false]);
    type("Please buy milk");
    say(["milk and eggs", false]);
    expect(box.text).toBe("Please buy milk and eggs");
    type("Please buy milk and eggs, thanks");
    say(["milk and eggs today", false]);
    expect(box.text).toBe("Please buy milk and eggs today, thanks");
    const one = session;
    type("Please buy oat milk and eggs today, thanks".replace("milk and", "milk or"));
    expect(speech.line()).toBe("Paused");
    expect(one.aborted).toBe(true);
    one.onresult?.({ results: [{ isFinal: true, 0: { transcript: "milk and eggs today" } }] });
    expect(box.text).toBe("Please buy oat milk or eggs today, thanks");
  });

  it("stops when something else empties the box, and puts nothing back", async () => {
    const { box, speech } = await listening();
    say(["buy milk", false]);
    box.text = "";
    say(["buy milk", true]);
    expect(box.text).toBe("");
    expect(speech.active()).toBe(false);
  });

  it("finishes with the last words, or after a second without them", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    for (const answers of [true, false]) {
      const opening = open();
      await vi.advanceTimersByTimeAsync(1);
      const { box, speech } = await opening;
      speech.toggle();
      await vi.advanceTimersByTimeAsync(1);
      session.onstart();
      say(["call", false]);
      const done = vi.fn();
      void speech.finish().then(done);
      if (answers) { say(["call mum", true]); session.onend(); }
      await vi.advanceTimersByTimeAsync(answers ? 0 : 999);
      expect(done).toHaveBeenCalledTimes(answers ? 1 : 0);
      await vi.advanceTimersByTimeAsync(1);
      expect(done).toHaveBeenCalledOnce();
      expect(box.text).toBe(answers ? "call mum" : "call");
      expect(speech.line()).toBe("");
      expect(session.aborted).toBe(true);
    }
  });

  it("keeps the words and the state of a new session when Speak is pressed during a send", async () => {
    const { speech } = await listening();
    say(["call", false]);
    const sent = speech.finish();
    speech.toggle();
    await tick();
    session.onstart();
    await sent;
    expect(speech.line()).toBe("Listening");
  });
});

describe("the desktop app's microphone", () => {
  const stops = () => app.calls.filter(([command]) => command === "speech_stop").map(([, args]) => args);
  beforeEach(() => { app.calls = []; window.__TAURI_INTERNALS__ = {}; });
  afterEach(() => { delete window.__TAURI_INTERNALS__; });

  async function speak() {
    const opened = await open();
    opened.speech.toggle();
    await tick();
    const start = app.calls.find(([command]) => command === "speech_start")![1];
    return { ...opened, start, hear: (event: string, data?: unknown) => start.events.onmessage({ event, data }) };
  }

  it("goes off when the box is left before it was on", async () => {
    const { speech, start } = await speak();
    speech.leave();
    await tick();
    expect(stops()).toEqual([]);
    app.started();
    await tick();
    expect(stops()).toEqual([{ id: start.id, drop: true }]);
  });

  it("stays off when the box is left while a new start waits for the last words", async () => {
    const { speech, hear } = await speak();
    app.started();
    hear("listening");
    speech.toggle();
    speech.toggle();
    speech.leave();
    await tick();
    expect(app.calls.filter(([command]) => command === "speech_start")).toHaveLength(1);
    expect(stops().at(-1).drop).toBe(true);
  });
});
