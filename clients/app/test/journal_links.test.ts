import { afterEach, describe, expect, it } from "vitest";
import { linkEntry, linkWords, shownWords } from "../src/journal_links";
import { noteLinkOver, setLinkStyle } from "../src/note_links";
import { referenceMarkdown } from "../src/references";

const note = (words: string, title: string) => ({ words, name: title, write: (typed: string) => noteLinkOver(title, typed) });
const person = (words: string, name: string) => ({ words, name, write: (typed: string) => referenceMarkdown("", typed, "people", "r1") });
const AQ = "Aquamarine (Arrayah residency)";

describe("links on an entry's own words", () => {
  afterEach(() => setLinkStyle("wikilink", () => []));

  it.each([
    ["a shortened, lower case name", "worked on aquamarine a bit more", [note("aquamarine", AQ)], `worked on [[${AQ}|aquamarine]] a bit more`],
    ["a typo", "worked on aquamarnie", [note("aquamarnie", AQ)], `worked on [[${AQ}|aquamarnie]]`],
    ["the title itself", "read Ideas today", [note("Ideas", "Ideas")], "read [[Ideas]] today"],
    ["the title in another case", "read ideas today", [note("ideas", "Ideas")], "read [[Ideas|ideas]] today"],
    ["words the AI gave in another case and spacing", "plan the  garden Party", [note("The garden party", "Party")], "plan [[Party|the  garden Party]]"],
    ["words the AI gave with another quote mark", "at Sam’s place", [note("Sam's place", "Flat")], "at [[Flat|Sam’s place]]"],
    ["the same case before another", "Sam and sam", [note("sam", "Samuel")], "Sam and [[Samuel|sam]]"],
    ["the first place only", "sam, then sam", [note("sam", "Sam")], "[[Sam|sam]], then sam"],
    ["whole words only", "same samba, ask sam's mum", [note("sam", "Sam")], "same samba, ask [[Sam|sam]]'s mum"],
    ["the longer of two that overlap", "met Sam Smith, Sam left", [note("Sam", "Sam"), note("Sam Smith", "Sam Smith")], "met [[Sam Smith]], [[Sam]] left"],
    ["a name with accents", "café with Zoë", [note("Zoë", "Zoë Lee")], "café with [[Zoë Lee|Zoë]]"],
    ["words with punctuation", "the check-in (v1.2+) went well", [note("check-in (v1.2+)", "Check-in")], "the [[Check-in|check-in (v1.2+)]] went well"],
    ["a second line, not words split over two", "saw\nsam", [note("saw sam", "X"), note("sam", "Sam")], "saw\n[[Sam|sam]]"],
    ["a person as a record", "dinner with shurui", [person("shurui", "Shurui Lin")], "dinner with [shurui](aquamarine:people/r1)"],
    ["a title a wikilink can't hold", "notes on c#", [note("c#", "C# [draft] | old")], "notes on [c#](C%23%20%5Bdraft%5D%20-%20old.md)"],
    ["words that aren't there", "a quiet day", [note("sam", "Sam")], "a quiet day"],
    ["words in code", "run `sam deploy`", [note("sam", "Sam")], "run `sam deploy`"],
    ["words in an address", "see https://sam.dev/sam and sam@sam.dev", [note("sam", "Sam")], "see https://sam.dev/sam and sam@sam.dev"],
    ["words in a tag", "#sam", [note("sam", "Sam")], "#sam"],
    ["words already in a link", "[[Sam|sam]] [sam](Sam.md) [sam](aquamarine:people/r9)", [note("sam", "Sam")], "[[Sam|sam]] [sam](Sam.md) [sam](aquamarine:people/r9)"],
    ["words inside a bracket", "[sam] left", [note("sam", "Sam")], "[sam] left"]
  ])("%s", (_, words, links, want) => {
    // The writer's name in the stamp is not the entry's.
    const stamp = "**13:19 · sam** ";
    expect(linkEntry(stamp + words, links).entry).toBe(stamp + want);
  });

  it("writes a Markdown link where the workspace does", () => {
    setLinkStyle("markdown", () => ["Work"]);
    expect(linkEntry("on aquamarine", [note("aquamarine", AQ)]).entry).toBe("on [aquamarine](Work/Aquamarine%20%28Arrayah%20residency%29.md)");
  });
});

describe("linkWords", () => {
  it.each([
    [`on [[${AQ}|aquamarine]] with [[Sam]]`, "on aquamarine with Sam"],
    ["[a \\[b\\]](Work/A%20b.md) and [shurui](aquamarine:people/r1)", "a [b] and shurui"],
    ["![[photo.png]] [site](https://example.com/a.md)", "![[photo.png]] [site](https://example.com/a.md)"],
    ["[tides.example/moon \\*new\\*](https://tides.example/moon)\nread [site](https://example.com/a)", "tides.example/moon *new*\nread [site](https://example.com/a)"]
  ])("%s", (text, want) => {
    expect(linkWords(text)).toBe(want);
  });
});

describe("shownWords", () => {
  it.each([
    ["&#35;tag, \\[ \\] and 50&#37;% &amp;nbsp; C:\\new", ["#tag, [ ] and 50%% &nbsp; C:\\new"]],
    ["`\\[x\\]` \\[[Sam]]", ["`\\[x\\]` [[Sam]]"]],
    ["[T \\[a\\] &#35;b](aquamarine:saved/1)\n![](https://e.org/a.png) end", ["T [a] #b\n", "", "https://e.org/a.png", " end"]]
  ])("%s", (text, want) => {
    expect(shownWords(text)).toEqual(want);
  });
});
