// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "solid-js/web";
import { Composer } from "../src/ui/composer";

afterEach(() => { document.body.replaceChildren(); });

function mount(onRecord?: () => void) {
  const onSend = vi.fn();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Composer placeholder="Write" onSend={onSend} onRecord={onRecord} />, root);
  const box = root.querySelector("textarea")!;
  const action = () => root.querySelector<HTMLButtonElement>(".composer-action")!;
  const type = (text: string) => { box.value = text; box.dispatchEvent(new InputEvent("input", { bubbles: true })); };
  const enter = () => box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  return { root, onSend, action, type, enter, dispose };
}

describe("the write row", () => {
  it("dims Send while the box is empty and sends with Enter once there is text", () => {
    const c = mount();
    expect(c.action().textContent).toBe("Send");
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

  it("shows Talk in Send's place while the box is empty, when recording is offered", () => {
    const onRecord = vi.fn();
    const c = mount(onRecord);
    expect(c.action().textContent).toBe("Talk");
    c.enter();
    expect(onRecord).not.toHaveBeenCalled();
    c.action().click();
    expect(onRecord).toHaveBeenCalledOnce();
    c.type("call mum");
    expect(c.action().textContent).toBe("Send");
    expect(c.root.querySelectorAll(".composer-box button")).toHaveLength(1);
    c.action().click();
    expect(c.onSend).toHaveBeenCalledWith("call mum");
    expect(c.action().textContent).toBe("Talk");
    c.dispose();
  });
});
