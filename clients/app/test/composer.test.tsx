// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, onTestFinished } from "vitest";
import { createSignal, mergeProps } from "solid-js";
import { render } from "solid-js/web";
import { Composer } from "../src/ui/composer";
import { startVoice } from "../src/voice_on";

afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); startVoice(); });

function mount(props: Partial<Parameters<typeof Composer>[0]> = {}) {
  const onSend = props.onSend ?? vi.fn();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Composer placeholder="Write" {...props} onSend={onSend} />, root);
  const box = root.querySelector("textarea")!;
  // Send is the box's last button.
  const action = () => [...root.querySelectorAll<HTMLButtonElement>(".composer-box button")].at(-1)!;
  const name = () => action().getAttribute("aria-label");
  const type = (text: string) => { box.value = text; box.dispatchEvent(new InputEvent("input", { bubbles: true })); };
  const enter = () => box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  return { root, box, onSend, action, name, type, enter, dispose };
}

describe("the write row", () => {
  it("dims Send while the box is empty and sends with Enter once there is text", () => {
    const c = mount();
    expect(c.name()).toBe("Send");
    expect(c.action().disabled).toBe(true);
    c.enter();
    expect(c.onSend).not.toHaveBeenCalled();
    c.type("buy milk");
    expect(c.action().disabled).toBe(false);
    c.enter();
    expect(c.onSend).toHaveBeenCalledWith("buy milk");
    expect(c.action().disabled).toBe(true);
    expect(c.root.querySelector(".composer-tools")).toBeNull();
    c.dispose();
  });

  it("puts the words back when a send fails, in front of words typed meanwhile", async () => {
    let fail!: () => void;
    const onSend = vi.fn(() => new Promise<boolean>((resolve) => { fail = () => resolve(false); }));
    const c = mount({ onSend });
    c.type("what is due");
    c.enter();
    expect(c.box.value).toBe("");
    fail();
    await vi.waitFor(() => expect(c.box.value).toBe("what is due"));
    c.enter();
    c.type("something else");
    fail();
    await vi.waitFor(() => expect(c.box.value).toBe("what is due\nsomething else"));
    c.dispose();
  });
});

describe("the microphone", () => {
  let session: { onstart(): void; onresult(e: unknown): void; onend(): void; stopped: boolean; aborted: boolean };
  // Safari, after the person agreed to Apple's service.
  function safari() {
    vi.stubGlobal("webkitSpeechRecognition", class {
      stopped = false; aborted = false;
      start() { session = this as never; }
      stop() { this.stopped = true; }
      abort() { this.aborted = true; }
    });
    vi.spyOn(navigator, "vendor", "get").mockReturnValue("Apple Computer, Inc.");
    localStorage.setItem("aquamarine.voice.apple.a1", "agreed");
    startVoice();
  }
  const button = (c: { root: Element }, name: string) => c.root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
  const say = (transcript: string, isFinal = false) => session.onresult({ results: [{ isFinal, 0: { transcript } }] });
  async function speaking(props: Partial<Parameters<typeof Composer>[0]> = {}, { touch = false, draft = "" } = {}) {
    safari();
    vi.stubGlobal("matchMedia", () => ({ matches: touch }));
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const c = mount(mergeProps({ voice: "a1" }, props));
    await vi.waitFor(() => expect(button(c, "Speak")).not.toBeNull());
    if (draft) {
      c.type(draft.replace("|", ""));
      c.box.setSelectionRange(draft.indexOf("|"), draft.indexOf("|"));
    }
    button(c, "Speak")!.click();
    session.onstart();
    return c;
  }

  it("shows only in a box that offers it, in a browser that has recognition", async () => {
    startVoice();
    const [without, plain] = [mount({ voice: "a1" }), (safari(), mount())];
    const c = mount({ voice: "a1" });
    await vi.waitFor(() => expect(button(c, "Speak")).not.toBeNull());
    expect(button(without, "Speak")).toBeNull();
    expect(button(plain, "Speak")).toBeNull();
    for (const m of [without, plain, c]) m.dispose();
  });

  it("writes the words into the box, tells the caller, and leaves the caret where the person is typing", async () => {
    const onChange = vi.fn();
    const c = await speaking({ onChange });
    expect(document.activeElement).toBe(c.box);
    say("call");
    expect(c.box.value).toBe("call");
    expect(onChange).toHaveBeenLastCalledWith("call", 4);
    c.type("Please call");
    c.box.setSelectionRange(3, 3);
    say("call mum");
    expect(c.box.value).toBe("Please call mum");
    expect(onChange).toHaveBeenLastCalledWith("Please call mum", 3);
    c.dispose();
  });

  it("sends once, with the last words, when Enter is pressed twice while listening", async () => {
    const c = await speaking();
    say("call");
    c.enter();
    c.enter();
    expect(session.stopped).toBe(true);
    expect(c.onSend).not.toHaveBeenCalled();
    say("call mum", true);
    session.onend();
    await vi.waitFor(() => expect(c.box.value).toBe(""));
    expect(c.onSend).toHaveBeenCalledTimes(1);
    expect(c.onSend).toHaveBeenCalledWith("call mum");
    c.dispose();
  });

  it("stops and sends nothing when the box turns to another text during a send", async () => {
    const [today, answer] = [createSignal(""), createSignal("")];
    const [text, turn] = createSignal(today);
    const c = await speaking({ get text() { return text(); } });
    say("call");
    c.enter();
    turn(answer);
    await vi.waitFor(() => expect(session.aborted).toBe(true));
    await Promise.resolve();
    expect(c.onSend).not.toHaveBeenCalled();
    expect(today[0]()).toBe("call");
    expect(c.box.value).toBe("");
    c.dispose();
  });

  // On a touch screen Speak keeps the focus, so the field can't hold the caret.
  it.each([false, true])("goes on from the caret in a second session (touch: %s)", async (touch) => {
    const c = await speaking({}, { touch, draft: "Buy | for Noor" });
    say("milk", true);
    session.onend();
    button(c, "Speak")!.click();
    session.onstart();
    say("and eggs", true);
    expect(c.box.value).toBe("Buy milk and eggs for Noor");
    c.dispose();
  });

  it.each<[string, boolean, boolean]>([
    ["back in the box", false, false],
    ["on another field that the person moved to", false, true],
    ["out of the box on a touch screen, which would open the keyboard", true, false]
  ])("a send of spoken words leaves the focus %s", async (_, touch, moves) => {
    const c = await speaking({}, { touch });
    const other = document.body.appendChild(document.createElement("input"));
    say("call mum");
    c.action().focus();
    c.action().click();
    if (moves) other.focus();
    else session.onend();
    await vi.waitFor(() => expect(c.onSend).toHaveBeenCalledWith("call mum"));
    expect(document.activeElement).toBe(moves ? other : touch ? c.action() : c.box);
    c.dispose();
  });

  it("listens on through the browser's question, and removes its line after a click elsewhere", async () => {
    const c = await speaking();
    session.onend();
    button(c, "Speak")!.click();
    window.dispatchEvent(new Event("blur"));
    expect(session.aborted).toBe(false);
    session.onstart();
    say("call");
    session.onend();
    const line = () => c.root.querySelector("[role=status]")!.textContent;
    expect(line()).toBe("Paused");
    document.body.click();
    expect(line()).toBe("");
    c.dispose();
  });

  it.each<[string, boolean, boolean, boolean]>([
    ["stops if the person is in another window", false, false, true],
    ["stops if the person is in an extension's frame", true, true, true],
    ["goes on if the focus comes back after the browser's question", false, false, false]
  ])("when listening starts, %s", async (_, pageFocus, inFrame, stops) => {
    const c = await speaking();
    session.onend();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => { vi.useRealTimers(); });
    button(c, "Speak")!.click();
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(pageFocus);
    if (inFrame) vi.spyOn(document, "activeElement", "get").mockReturnValue(document.createElement("iframe"));
    window.dispatchEvent(new Event("blur"));
    session.onstart();
    say("call");
    vi.advanceTimersByTime(200);
    expect(session.aborted).toBe(false);
    if (!stops) focus.mockReturnValue(true);
    vi.advanceTimersByTime(1000);
    expect(session.aborted).toBe(stops);
    expect(c.root.querySelector("[role=status]")!.textContent).toBe(stops ? "" : "Listening");
    expect(c.box.value).toBe("call");
    c.dispose();
  });

  it.each<[string, boolean, (c: Awaited<ReturnType<typeof speaking>>) => void]>([
    ["a click outside the box", true, () => document.body.click()],
    ["a click in an extension's frame or another window", true, () => window.dispatchEvent(new Event("blur"))],
    ["an input method composing", false, (c) => c.box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))],
    ["the box going away", false, (c) => c.dispose()]
  ])("stops listening on %s", async (_, leaves, act) => {
    const c = await speaking();
    say("call");
    act(c);
    expect(session.aborted).toBe(true);
    if (leaves) expect(c.root.querySelector("[role=status]")!.textContent).toBe("");
    c.dispose();
  });
});
