import { describe, expect, it } from "vitest";
import { closeHistory, redo, undo } from "prosemirror-history";
import { TextSelection, type EditorState } from "prosemirror-state";
import { fromMarkdown, toMarkdown, type Parsed } from "../src/editor/markdown_doc";
import { createState } from "../src/editor/rich";
import { takeMarkdown, touchesSelection } from "../src/editor/take_rich";

// An agent's lines go into the open note while the member writes in it.

const NOTE = `Saturday 13 March, in the hall.

## Setting up
We can get in from 8:30.
Bring *four*   tables.

*  Theo has the cash box
*  coins
    - $50
    - [ ] count them

+ Maya
+ Priya

1) one
2) two

| a  |b|
|--|:-:|
| 1 | 2|

\`\`\`js
let  a = 1;

\`\`\`

%% columns %%
%% column %%
Left  text
%% column %%
Right
%% end columns %%

> [!note] Food
> Label *everything*

<div align="center">

Middle

</div>

![[drawing 1.svg]]
%% live: tasks today %%

[ref]: https://example.com

The money goes to the reading corner.
`;
const open = (markdown: string) => {
  const parsed = fromMarkdown(markdown);
  return { parsed, state: createState(parsed.doc, { placeholder: "" }) };
};
const at = (state: EditorState, words: string) => {
  let pos = -1;
  state.doc.descendants((node, p) => { if (pos < 0 && node.isText && node.text!.includes(words)) pos = p + node.text!.indexOf(words) + words.length; });
  return pos;
};
const type = (state: EditorState, words: string, text: string) => {
  const pos = at(state, words);
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
  return state.apply(state.tr.insertText(text));
};
const caretAfter = (state: EditorState) => state.selection.$head.parent.textBetween(0, state.selection.$head.parentOffset, " ", " ");
const take = (state: EditorState, parsed: Parsed, next: string) => {
  const taken = takeMarkdown(state, next);
  expect(taken, next).not.toBeNull();
  return { state: state.apply(taken!.tr), parsed: taken!.parsed, taken: taken! };
};

describe("text from outside the open note", () => {
  for (const [ending, note] of [["\\n", NOTE], ["\\r\\n", NOTE.replace(/\n/g, "\r\n")]] as const) {
    it(`goes in to the byte and leaves the caret, with ${ending}`, () => {
      const lines = note.split("\n");
      lines.forEach((line, i) => {
        const words = /[A-Za-z]{3,}/.exec(line);
        if (!words || line.startsWith("%%") || line.startsWith("```") || line.startsWith("<")) return;
        const first = open(note);
        const typed = type(first.state, i < 10 ? "reading corner" : "13 March", " typed ");
        const mine = toMarkdown(typed.doc, first.parsed);
        const next = mine.split("\n").map((l) => (l === line ? l.replace(words[0], "Agent words") : l)).join("\n");
        if (next === mine) return;
        const { state, parsed } = take(typed, first.parsed, next);
        expect(toMarkdown(state.doc, parsed)).toBe(next);
        expect(caretAfter(state)).toBe(caretAfter(typed));
        // What is typed next is written on top of it.
        const on = state.apply(state.tr.insertText("on"));
        expect(toMarkdown(on.doc, parsed)).toBe(next.replace(" typed ", " typed on"));
      });
    });
  }

  it("keeps a space and an empty line that the member is typing", () => {
    const first = open(NOTE);
    let state = type(first.state, "from 8:30.", " ");
    state = state.apply(state.tr.insert(0, state.schema.nodes.paragraph.create()));
    const mine = toMarkdown(state.doc, first.parsed);
    const next = mine.replace("reading corner", "library");
    const taken = takeMarkdown(state, next);
    if (taken) {
      const now = state.apply(taken.tr);
      expect(now.doc.firstChild!.content.size).toBe(0);
      expect(now.doc.textContent).toContain("8:30. ");
      expect(now.doc.textContent).toContain("to the library");
    }
  });

  it("is on neither side's undo list", () => {
    const first = open(NOTE);
    let state = type(first.state, "13 March", " mine");
    const before = toMarkdown(state.doc, first.parsed);
    const done = take(state, first.parsed, before.replace("Maya", "Maya Lee").replace("We can get in from 8:30.", "The hall opens at 8:30."));
    state = done.state;
    state = state.apply(state.tr.insertText(" more"));
    undo(state, (tr) => { state = state.apply(tr); });
    undo(state, (tr) => { state = state.apply(tr); });
    expect(toMarkdown(state.doc, done.parsed)).toBe(NOTE.replace("Maya", "Maya Lee").replace("We can get in from 8:30.", "The hall opens at 8:30."));
    redo(state, (tr) => { state = state.apply(tr); });
    expect(state.doc.textContent).toContain("13 March mine");
    expect(state.doc.textContent).toContain("The hall opens");
  });

  it("knows the paragraph the member is in from the ones beside it", () => {
    const { state } = open("One here.\n\n- two\n- three\n\nFour\n");
    const inItem = state.apply(state.tr.setSelection(TextSelection.create(state.doc, at(state, "two"))));
    const touched = (next: string) => touchesSelection(inItem, takeMarkdown(inItem, next)!);
    expect(touched("One here.\n\n- two!\n- three\n\nFour\n")).toBe(true);
    expect(touched("One here.\n\n- two\n- 3\n\nFour\n")).toBe(false);
    expect(touched("One.\n\n- two\n- three\n\nFour\n")).toBe(false);
    const inFirst = state.apply(state.tr.setSelection(TextSelection.create(state.doc, at(state, "here."))));
    expect(touchesSelection(inFirst, takeMarkdown(inFirst, "One here.\n\nAdded\n\n- two\n- three\n\nFour\n")!)).toBe(false);
  });

  it("keeps a space being typed in a list whose other item changes", () => {
    const first = open("- one\n- two\n- three\n");
    const typed = type(first.state, "two", " ");
    const mine = toMarkdown(typed.doc, first.parsed);
    const { state } = take(typed, first.parsed, mine.replace("one", "1").replace("three", "3"));
    expect(state.apply(state.tr.insertText("more")).doc.textContent).toBe("1two more3");
  });

  it("never undoes what came from elsewhere into the text typed", () => {
    const first = open("One.\n\nEnd.\n");
    const typed = type(first.state, "One.", " two three");
    const mine = toMarkdown(typed.doc, first.parsed);
    let { state } = take(typed, first.parsed, mine.replace("two", "two agent"));
    undo(state, (tr) => { state = state.apply(tr); });
    expect(state.doc.textContent).toContain("agent");
    // What the member deletes themselves comes back and goes again.
    const from = at(state, "agent") - 5;
    state = state.apply(closeHistory(state.tr.delete(from, from + 5)));
    undo(state, (tr) => { state = state.apply(tr); });
    expect(state.doc.textContent).toContain("agent");
    redo(state, (tr) => { state = state.apply(tr); });
    expect(state.doc.textContent).not.toContain("agent");
  });
});
