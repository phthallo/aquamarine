// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSpeech } from "../src/speech";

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
      available: async ({ langs: [lang] }: { langs: string[] }) => packs[lang!] ?? "unavailable",
      install: async ({ langs: [lang] }: { langs: string[] }) => { packs[lang!] = "available"; return true; }
    });
  }
  vi.stubGlobal("webkitSpeechRecognition", Recognition);
  vi.spyOn(navigator, "vendor", "get").mockReturnValue(vendor);
  vi.spyOn(navigator, "language", "get").mockReturnValue(language);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(!offline);
  Object.defineProperty(navigator, "userAgentData", { configurable: true, value: brand && { brands: [{ brand: "Chromium" }, { brand }] } });
}

const say = (...parts: [string, boolean][]) => session.onresult({ results: parts.map(([transcript, isFinal]) => ({ isFinal, 0: { transcript } })) });

async function open(text = "") {
  const box = { text };
  const speech = createSpeech({ text: () => box.text, write: (next) => { box.text = next; } });
  await new Promise((resolve) => setTimeout(resolve));
  const type = (next: string) => { speech.typed(box.text, next); box.text = next; };
  return { box, speech, type };
}

async function listening(text = "") {
  const opened = await open(text);
  opened.speech.toggle();
  session.onstart();
  return opened;
}

beforeEach(() => { starts = []; session = null; localStorage.clear(); });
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
    expect(speech.line()).toBe(line ?? "");
    expect(starts).toEqual(expected);
  });

  it("asks once for each service and starts only after the answer", async () => {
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

  it("listens on the device after the download", async () => {
    browser({ packs: { "en-US": "downloadable" } });
    const { speech } = await open();
    speech.toggle();
    await speech.download();
    expect(speech.line()).toBe("English is downloaded");
    speech.toggle();
    expect(starts).toEqual([{ lang: "en-US", onDevice: true }]);
  });
});

describe("a session that fails", () => {
  it.each<[string, Browser, string, boolean]>([
    ["not-allowed", SAFARI, "Microphone access is off", true],
    ["no-speech", SAFARI, "Nothing heard", true],
    ["audio-capture", SAFARI, "Voice stopped", true],
    ["service-not-allowed", SAFARI, "No speech service", true],
    ["network", { ...SAFARI, offline: true }, "Voice needs a connection", true],
    ["network", SAFARI, "No speech service", false]
  ])("%s", async (error, as, line, offered) => {
    browser({ ...as, offline: false });
    localStorage.setItem("speech:apple", "agreed");
    const { speech } = await listening();
    if (as.offline) vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    session.onerror({ error });
    expect(speech.line()).toBe(line);
    expect((await open()).speech.available()).toBe(offered);
  });

  it("keeps offering a service that has worked, and tries a refused one again after an update", async () => {
    browser(SAFARI);
    localStorage.setItem("speech:apple", "agreed");
    const { speech } = await listening();
    say(["hello", true]);
    session.onerror({ error: "network" });
    expect(speech.line()).toBe("Voice needs a connection");

    localStorage.setItem("speech:apple", "agreed");
    await listening();
    session.onerror({ error: "network" });
    expect((await open()).speech.available()).toBe(false);
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("a newer version");
    expect((await open()).speech.available()).toBe(true);
  });
});

describe("the words", () => {
  beforeEach(() => browser({ packs: { "en-US": "available" } }));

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
    session.onstart();
    await sent;
    expect(speech.line()).toBe("Listening");
  });
});
