// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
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
    localStorage.setItem("speech:apple", "agreed");
    startVoice();
  }
  const button = (c: { root: Element }, name: string) => c.root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
  const say = (transcript: string, isFinal = false) => session.onresult({ results: [{ isFinal, 0: { transcript } }] });
  async function speaking(props: Partial<Parameters<typeof Composer>[0]> = {}) {
    safari();
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const c = mount(mergeProps({ voice: true }, props));
    await vi.waitFor(() => expect(button(c, "Speak")).not.toBeNull());
    button(c, "Speak")!.click();
    session.onstart();
    return c;
  }

  it("shows only in a box that offers it, in a browser that has recognition", async () => {
    startVoice();
    const [without, plain] = [mount({ voice: true }), (safari(), mount())];
    const c = mount({ voice: true });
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

  it.each<[string, (c: Awaited<ReturnType<typeof speaking>>) => void]>([
    ["a click outside the box", () => document.body.click()],
    ["an input method composing", (c) => c.box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))],
    ["the box going away", (c) => c.dispose()]
  ])("stops listening on %s", async (_, act) => {
    const c = await speaking();
    say("call");
    act(c);
    expect(session.aborted).toBe(true);
    c.dispose();
  });
});
