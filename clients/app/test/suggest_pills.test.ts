import { describe, it, expect } from "vitest";
import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { EditorState as SourceState } from "@codemirror/state";
import { EditorView as SourceView } from "@codemirror/view";
import { SuggestionTracker, Vocabulary, type Frame, type Result } from "../src/suggestions";
import { pillsPlace, PILLS_WIDTH, type SuggestHooks } from "../src/editor/suggest";
import { richSuggestions } from "../src/editor/suggest_rich";
import { sourceSuggestions } from "../src/editor/suggest_source";
import { fromMarkdown } from "../src/editor/markdown_doc";

const SENTENCE = "Theo wants a 2-minute slot at the opening talk.";
const NOTE = `Sponsors\n\n- ${SENTENCE}\n- Logo on the sleeve`;

// The plan label "link Theo Lindqvist" while the caret is in the sentence,
// as the AI layer adds it.
function hooks(): SuggestHooks {
  const vocab = new Vocabulary({ notes: [], records: [], tags: [] }, []);
  const tracker = new SuggestionTracker(() => vocab, { today: () => "2026-12-20" });
  const layer = (frame: Frame, result: Result): Result => {
    const block = frame.blocks.find((b) => b.text.endsWith(SENTENCE));
    const inside = block && frame.caret != null && frame.caret >= block.from && frame.caret <= block.from + block.text.length;
    return { ...result, plan: inside ? { at: block.from + block.text.length, items: [{ parts: ["link Theo Lindqvist"] }] } : null };
  };
  return { tracker, layer, on: () => true, focused: () => true, composing: () => false, onResult: () => {}, onPick: () => {} };
}

// Every element the editor drew inside the sentence's own text block that
// is not the text itself: none may sit in the text's flow.
function inFlow(block: Element) {
  return [...block.querySelectorAll<HTMLElement>(".suggest-pills, .suggest-plan, .suggest-line")]
    .filter((el) => el.closest<HTMLElement>(".suggest-pills")?.style.position !== "absolute");
}

const escape = (target: Element) => {
  const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e.defaultPrevented;
};

describe("a suggestion's plan label", () => {
  it("in the rich editor, appears with the caret in the sentence without entering the text's flow, and Escape hides it", async () => {
    const doc = fromMarkdown(NOTE).doc;
    const view = new EditorView(document.body.appendChild(document.createElement("div")), { state: EditorState.create({ doc, plugins: [richSuggestions(hooks())], selection: TextSelection.atStart(doc) }) });
    const block = () => [...view.dom.querySelectorAll("p")].find((p) => p.textContent!.startsWith("Theo"))!;
    expect(block().querySelector(".suggest-plan")).toBeNull();

    let inside = 0;
    view.state.doc.descendants((node, pos) => { if (node.isText && node.text === SENTENCE) inside = pos + 4; });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, inside)));
    expect(block().querySelector(".suggest-plan")?.textContent).toBe("link Theo Lindqvist");
    expect(inFlow(block())).toEqual([]);

    await Promise.resolve();
    // jsdom measures no room, so it is the popup.
    expect(block().querySelector<HTMLElement>(".suggest-pills")!.dataset.place).toBe("popup");
    expect(escape(view.dom)).toBe(true);
    expect(block().querySelector(".suggest-pills")!.hasAttribute("data-escaped")).toBe(true);
    expect(escape(view.dom)).toBe(false);
    view.destroy();
  });

  it("in the source editor, appears with the caret in the sentence without entering the text's flow, and Escape hides it", async () => {
    const view = new SourceView({ parent: document.body.appendChild(document.createElement("div")), state: SourceState.create({ doc: NOTE, extensions: [sourceSuggestions(hooks())] }) });
    const line = () => [...view.contentDOM.querySelectorAll(".cm-line")].find((l) => l.textContent!.includes("Theo"))!;
    expect(line().querySelector(".suggest-plan")).toBeNull();

    view.dispatch({ selection: { anchor: NOTE.indexOf("Theo") + 4 } });
    expect(line().querySelector(".suggest-plan")?.textContent).toBe("link Theo Lindqvist");
    expect(inFlow(line())).toEqual([]);

    await Promise.resolve();
    expect(line().querySelector<HTMLElement>(".suggest-pills")!.dataset.place).toBe("popup");
    expect(escape(view.contentDOM)).toBe(true);
    expect(line().querySelector(".suggest-pills")!.hasAttribute("data-escaped")).toBe(true);
    view.destroy();
  });

  it.each([
    // [label's unwrapped width, room in the left margin, place, width]
    [140, 300, "margin", 140],
    [140, 140, "margin", 140],
    [140, 139, "margin", 139],
    [140, 119, "popup", 0],
    [90, 100, "margin", 90],
    [90, 89, "popup", 0],
    // A long label wraps into the margin when it has room for at least 120px.
    [400, 300, "margin", PILLS_WIDTH],
    [400, 150, "margin", 150],
    [400, 119, "popup", 0],
    [400, 0, "popup", 0]
  ] as const)("a %ipx label with %ipx of margin goes in the %s", (natural, room, place, width) => {
    expect(pillsPlace(natural, room)).toEqual({ place, width });
  });
});
