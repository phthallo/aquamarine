// The rules for a web address: which are one page, and which the server may be
// asked to read.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { addressesIn, keyOf, mayRead, samePlace } from "../src/saved_address";
import cases from "../../../crates/aquamarine-core/src/web_address_cases.json";

// The Saved extension has its own copy of the rule, since it can't load the
// app's files.
const extension = readFileSync(resolve(fileURLToPath(import.meta.url), "../../../../community/saved/main.js"), "utf8");
const start = extension.indexOf("const TRACKING");
const extensionKeyOf = new Function(`${extension.slice(start, extension.indexOf("const siteOf", start))}return keyOf;`)() as typeof keyOf;

describe.each([["the app", keyOf], ["the Saved extension", extensionKeyOf]])("one page in %s", (_, key) => {
  it.each([
    ["https://tides.example/moon", "https://tides.example/moon#spring", true],
    ["https://tides.example/moon", "http://TIDES.example/moon/", true],
    ["https://tides.example/", "https://tides.example", true],
    ["https://tides.example/moon?day=3", "https://tides.example/moon?utm_source=mail&day=3&utm_medium=x&fbclid=1&gclid=2", true],
    ["https://tides.example/moon?day=3", "https://tides.example/moon?day=4", false],
    ["https://tides.example/moon", "https://tides.example/Moon", false],
    ["https://tides.example/moon", "https://www.tides.example/moon", false],
    ["https://tides.example/moon", "https://tides.example:8443/moon", false],
    ["https://tides.example/#/moon", "https://tides.example/#/sun", false],
    ["https://tides.example/#!moon", "https://tides.example/", false],
    ["https://tides.example/#/moon", "https://tides.example/?utm_source=mail#/moon", true]
  ])("%s and %s: %s", (one, other, same) => {
    expect(key(one) === key(other)).toBe(same);
  });
});

// The server has the same rules (crates/aquamarine-core/src/web_address.rs).
describe("the cases shared with the server", () => {
  it.each(cases.keys.filter(([address]) => /^https?:\/\/[^/]/.test(address!)))("%s", (address, key) => {
    expect([keyOf(address!), extensionKeyOf(address!)]).toEqual([key, key]);
  });
  it.each(cases.texts as [string, string[]][])("%s", (text, keys) => {
    expect(addressesIn(text)).toEqual(keys);
  });
});

// The second address is one that the page names or was redirected to.
describe("another address of one page", () => {
  it.each([
    ["https://tides.example/2026/spring-tides", "https://tides.example/", false],
    ["https://tides.example/2026/spring-tides", "https://tides.example/sorry?from=/2026/spring-tides", false],
    ["https://tides.example/2026/spring-tides", "https://tides.example/2026", false],
    ["https://tides.example/spring/index.html", "https://tides.example/index.html", false],
    ["https://tides.example/view?id=41", "https://tides.example/view", false],
    ["https://tides.example/view?id=41", "https://tides.example/view?id=42", false],
    ["https://tides.example/", "https://tides.example/welcome", false],
    ["https://tides.example/", "https://www.tides.example/", true],
    ["https://tides.example/2026/spring-tides.html", "https://www.tides.example/spring-tides", true],
    ["https://tides.example/2026/spring-tides?ref=mail", "https://tides.example/2026/spring-tides", true],
    ["https://tides.example/view?id=41", "https://tides.example/41/spring-tides", true],
    ["https://tides.example/watch?v=dQw4&list=a", "https://tides.example/watch?v=dQw4", true],
    ["https://tides.example/spring-tides", "https://tides.example/spring-tides?page=2", false],
    ["https://tides.example/spring-tides?page=2", "https://tides.example/spring-tides", false],
    ["https://tides.example/spring-tides?page=2", "https://tides.example/spring-tides?page=3", false],
    ["https://tides.example/spring-tides", "https://tides.example/spring-tides?ref=mail", true],
    ["https://tides.example/read?id=1234", "https://tides.example/1234/title", true]
  ])("%s as %s: %s", (own, other, same) => {
    expect(samePlace(keyOf(own), keyOf(other))).toBe(same);
  });
});

describe("an address the server may read", () => {
  it.each([
    "https://en.wikipedia.org/wiki/Tide",
    "https://news.example/2026/12/03/why-the-sea-rises-and-falls-twice-a-day",
    "https://shop.example/item?id=48213&colour=blue",
    "https://video.example/watch?v=dQw4w9WgXcQ",
    "https://journal.example/doi/10.1234/tides.2026.00041"
  ])("%s", (address) => { expect(mayRead(address)).toBe(true); });

  it.each([
    "http://tides.example/moon",
    "https://tides.example/#/moon",
    "https://ada:pass@tides.example/moon",
    "https://localhost/notes",
    "https://nas/films",
    "https://printer.local/",
    "https://wiki.corp/pay",
    "https://laptop.tail1234.ts.net/",
    "https://192.168.1.20/",
    "https://[fe80::1]/",
    "https://files.example/report?token=abc",
    "https://files.example/report?X-Amz-Signature=abc",
    "https://files.example/report?access_token=abc",
    "https://files.example/reset?code=123456",
    "https://files.example/report?x=9f8e7d6c5b4a39281706f5e4",
    "https://files.example/report?x=6f1c2a3b-4d5e-6f70-8192-a3b4c5d6e7f8",
    "https://files.example/report?x=1AbCdEf-GhIjKl_MnOpQrStUv",
    "https://docs.example/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit",
    "https://docs.example/share/6f1c2a3b-4d5e-6f70-8192-a3b4c5d6e7f8",
    "https://docs.example/Budget-6f1c2a3b-4d5e-6f70-8192-a3b4c5d6e7f8",
    "https://notes.example/Trip-plan-9f8e7d6c5b4a39281706f5e4d3c2b1a0"
  ])("not %s", (address) => { expect(mayRead(address)).toBe(false); });
});
