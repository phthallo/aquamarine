// @vitest-environment jsdom
import { describe, it, expect, onTestFinished } from "vitest";
import { connectFrame, inlineFrame } from "../src/extensions/frame_host";
import { html, tabs } from "../src/extensions/ui.js";
import { sanitizeView } from "../src/extensions/view";

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("extension form submit", () => {
  it("shows Saving on the submit button until the app answers, and gives it back when nothing renders", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const acts: string[] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: (action) => acts.push(action) });
    frame.post({ t: "render", html: `<form class="ext-form" data-action="save"><input type="text" name="title" value="Netflix"><button type="submit" class="btn-primary">Save</button></form>` });
    await settle();
    const button = () => frame.el.querySelector<HTMLButtonElement>("button[type=submit]")!;

    frame.el.querySelector("form")!.requestSubmit(button());
    await settle();
    expect(acts).toEqual(["save"]);
    expect([button().textContent, button().disabled, button().getAttribute("aria-busy")]).toEqual(["Saving…", true, "true"]);

    // A refused or failed save renders nothing, so the app hands the button back.
    frame.post({ t: "idle", n: acts.length });
    await settle();
    expect([button().textContent, button().disabled, button().getAttribute("aria-busy")]).toEqual(["Save", false, null]);
    frame.destroy();
  });

  it("keeps what a click did when a render arrives before it: Save waits for its answer, and an opened menu stays until it closes", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    onTestFinished(() => { frame.destroy(); frame.el.remove(); });
    let dropped = 0;
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: () => {}, undrawn: () => { dropped++; } });
    const draw = async (count: number, error = "") => {
      frame.post({ t: "render", html: `<p>${count}</p><details class="ext-more"><summary>More</summary><button type="button" data-go="gifts">Gifts</button></details><form data-action="save" data-guard><label class="ext-field"><input type="text" name="title" value="Netflix">${error}</label><button type="submit">Save</button></form>` });
      await settle();
    };
    const find = (selector: string) => frame.el.querySelector<HTMLElement>(selector)!;
    const press = async (selector: string, count: number) => {
      find(selector).dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      await draw(count);
      find(selector).dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
      await settle();
      find(selector).click();
      await settle();
      await settle();
    };

    await draw(1);
    await press("summary", 2);
    expect([find("details").hasAttribute("open"), find("p").textContent]).toEqual([true, "1"]);
    find("details").removeAttribute("open");
    await settle();
    expect([find("p").textContent, dropped]).toEqual(["2", 0]);

    await press("[type=submit]", 3);
    expect([find("[type=submit]").textContent, find("p").textContent, dropped]).toEqual(["Saving…", "2", 1]);
    await draw(4, `<small class="ext-field-error">Pick another title.</small>`);
    expect(document.activeElement).toBe(find("[name=title]"));
  });

  it("shows why a save was refused when the answer comes before the press has ended, in a page that sits in one of the app's own records", async () => {
    const frame = inlineFrame("view");
    // As the demo does, where the app names the record on what holds the view.
    const app = document.createElement("div");
    app.dataset.ref = "record:recipes/recipes/r1";
    app.append(frame.el);
    document.body.append(app);
    onTestFinished(() => { frame.destroy(); app.remove(); });
    const refs: string[] = [], acts: string[] = [];
    const draw = (error: string) => frame.post({ t: "render", html: `<button type="button" data-action="more">More</button><form data-action="save" data-guard><label class="ext-field"><input type="text" name="title" value="">${error}</label><button type="submit">Save</button></form>` });
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], ref: (id) => refs.push(id), act: (action) => {
      acts.push(action);
      draw(`<small class="ext-field-error">Give it a method.</small>`);
    } });
    draw("");
    await settle();
    const save = () => frame.el.querySelector<HTMLButtonElement>("[type=submit]")!;
    const input = frame.el.querySelector("input")!;
    input.value = "Soup";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    save().dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    save().dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    save().click();
    await settle();
    await settle();
    expect([save().textContent, frame.el.querySelector(".ext-field-error")?.textContent]).toEqual(["Save", "Give it a method."]);
    frame.el.querySelector<HTMLElement>("[data-action=more]")!.click();
    await settle();
    expect([acts, refs]).toEqual([["save", "more"], []]);
  });

  it("puts focus on the field of a row just added, and after a remove on the next row's button or the one that adds", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    onTestFinished(() => { frame.destroy(); frame.el.remove(); });
    let lists = { person: ["ana"], name: ["A", "B", "C"] };
    const op = (value: string) => `name="op" value="${value}"`;
    const row = (kind: string, value: string, i: number) => `<div class="ext-repeat"><select aria-label="Kind"><option>${value}</option></select>${kind === "name" ? `<input type="hidden" name="n"><input type="text" name="name[]" value="${value}">` : ""}<button ${op(`${kind}_remove:${i}`)}>x</button></div>`;
    const group = (kind: "person" | "name") => `<fieldset>${lists[kind].map((v, i) => row(kind, v, i)).join("")}<div><button ${op(`${kind}_add`)}>Add</button></div></fieldset>`;
    const draw = async () => {
      // The names' own part of the form goes with the last one.
      const names = lists.name.length ? group("name") : `<details class="ext-more"><summary>Add details</summary><button ${op("name_add")}>Names</button></details>`;
      frame.post({ t: "render", html: `<form data-action="save" data-guard="ready"><button data-save>Save</button>${group("person")}${names}</form>` });
      await settle();
    };
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: (_action, data) => {
      const [, kind, does, at] = /^(person|name)_(add|remove):?(\d*)$/.exec(String((data as { op: string }).op))!;
      if (does === "add") lists[kind as "name"].push(""); else lists[kind as "name"].splice(Number(at), 1);
    } });
    const find = (value: string) => frame.el.querySelector<HTMLButtonElement>(`button[value="${value}"]`)!;
    const press = async (value: string) => { find(value).focus(); find(value).click(); await settle(); await draw(); };
    await draw();

    await press("name_add");
    expect(document.activeElement).toBe([...frame.el.querySelectorAll('[name="name[]"]')].at(-1));
    await press("person_add");
    expect(document.activeElement).toBe([...frame.el.querySelectorAll("fieldset")][0].querySelectorAll(".ext-select-button")[1]);
    await press("name_remove:1");
    expect(document.activeElement).toBe(find("name_remove:1"));
    await press("name_remove:2");
    expect(document.activeElement).toBe(find("name_add"));
    await press("name_remove:0");
    await press("name_remove:0");
    expect(document.activeElement).toBe(frame.el.querySelector("summary"));
    // A render after that leaves the focus alone.
    find("person_add").focus();
    await draw();
    expect(document.activeElement).not.toBe(frame.el.querySelector("summary"));
  });

  it("draws a select as the app's menu button that sends the chosen value and runs its action", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const acts: [string, Record<string, unknown>][] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: (action, data) => acts.push([action, data]) });
    frame.post({ t: "render", html: `<label class="ext-field"><span>Sort</span><select name="sort" data-action="sort"><option value="new">Newest</option><option value="az">Name A to Z</option></select></label>` });
    await settle();
    const button = () => frame.el.querySelector<HTMLButtonElement>(".ext-select-button")!;
    const options = () => [...frame.el.querySelectorAll("[role=option]")].map((o) => o.textContent);
    expect([button().textContent, frame.el.querySelector("select")!.hidden, button().getAttribute("aria-expanded")]).toEqual(["Newest", true, "false"]);

    button().click();
    expect([button().getAttribute("aria-expanded"), options()]).toEqual(["true", ["Newest", "Name A to Z"]]);
    button().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    button().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
    expect([button().textContent, acts]).toEqual(["Name A to Z", [["sort", { value: "az" }]]]);
    frame.destroy();
  });

  it("asks before a tab leaves a changed form, with the focus still on the chosen tab, and never for the chosen tab itself", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const went: [string, string | null][] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: () => {}, go: (path, ask) => went.push([path, ask?.title ?? null]) });
    frame.post({ t: "render", path: "ana", html: sanitizeView(String(html`${tabs([{ label: "Timeline", go: "ana" }, { label: "Gifts", go: "ana/gifts" }], "ana", { label: "Ana", panel: "ana-page" })}<section id="ana-page"><form data-action="log" data-guard><textarea name="summary"></textarea></form></section>`)) });
    await settle();
    const tab = (name: string) => [...frame.el.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent === name)!;
    const text = frame.el.querySelector("textarea")!;
    text.value = "The trip";
    text.dispatchEvent(new InputEvent("input", { bubbles: true }));

    tab("Timeline").click();
    await settle();
    expect(went).toEqual([]);
    tab("Timeline").focus();
    tab("Timeline").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    await settle();
    expect(went).toEqual([["ana/gifts", "Discard changes?"]]);
    expect(document.activeElement).toBe(tab("Timeline"));
    expect(text.value).toBe("The trip");
    frame.destroy();
    frame.el.remove();
  });

  it("empties the field in use once its form is saved, and keeps text typed during the save or sent back with an error", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const sent: unknown[] = [];
    const went: (string | null)[] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: (_action, data) => sent.push(data.summary), go: (_path, ask) => went.push(ask?.title ?? null) });
    const draw = async (error = "") => {
      frame.post({ t: "render", path: "ana", html: `<button type="button" data-go="ana/gifts">Gifts</button><form data-action="log" data-guard>${error}<textarea name="summary"></textarea><button>Log</button></form>` });
      await settle();
    };
    const text = () => frame.el.querySelector("textarea")!;
    const type = (value: string) => { text().focus(); text().value = value; text().dispatchEvent(new InputEvent("input", { bubbles: true })); };
    const save = async () => { text().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true })); await settle(); };
    const leave = async () => { frame.el.querySelector<HTMLElement>("[data-go]")!.click(); await settle(); return went.at(-1); };

    await draw();
    type("The trip");
    await save();
    await draw();
    expect([sent, text().value, document.activeElement === text()]).toEqual([["The trip"], "", true]);
    expect(await leave()).toBeNull();

    type("Lunch");
    await save();
    type("Lunch, then a walk");
    await draw();
    expect([text().value, await leave()]).toEqual(["Lunch, then a walk", "Discard changes?"]);

    await save();
    await draw(`<div class="ext-error">Pick a day.</div>`);
    expect(text().value).toBe("Lunch, then a walk");

    // A sync draws the view during a save that then fails.
    await save();
    await draw();
    frame.post({ t: "idle", n: sent.length, error: "Offline" });
    await settle();
    expect([text().value, await leave()]).toEqual(["Lunch, then a walk", "Discard changes?"]);
    frame.destroy();
    frame.el.remove();
  });

  it("leaves an untouched form without asking after the view sends it back with errors, and asks once it differs", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const went: (string | null)[] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: () => {}, go: (_path, ask) => went.push(ask?.title ?? null) });
    const form = (guard: string, name: string, error: string) =>
      `<button type="button" data-go="">People</button><form class="ext-form" data-action="save" data-guard="${guard}">` +
      `<label class="ext-field${error ? " invalid" : ""}"><span>Name</span><input type="text" name="full_name" value="${name}"${error ? ` aria-invalid="true"` : ""}>${error}</label>` +
      `<input type="date" name="birthday" value=""><label><input type="checkbox" name="birthday_no_year" value="1"> Year unknown</label>` +
      `<button type="submit">Save</button></form>`;
    const draw = async (html: string) => { frame.post({ t: "render", path: "new", html }); await settle(); };
    const leave = async () => { frame.el.querySelector<HTMLElement>("[data-go]")!.click(); await settle(); return went.at(-1); };
    const error = `<small class="ext-field-error">Give them a name.</small>`;

    await draw(form("", "", ""));
    frame.el.querySelector("form")!.requestSubmit();
    await draw(form("ready", "", error));
    expect(await leave()).toBeNull();

    await draw(form("ready", "Ada", error));
    expect(await leave()).toBe("Discard changes?");
    frame.destroy();
  });

  it("sends a tag still in its box with the form, and sends nothing while a required page isn't picked", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    onTestFinished(() => { frame.destroy(); frame.el.remove(); });
    const sent: Record<string, unknown>[] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: async () => [{ value: "p1", label: "Garden plan" }], act: (_action, data) => sent.push(data) });
    frame.post({ t: "render", html: `<form data-action="save"><label class="ext-field"><span>Page</span><input type="text" data-picker="note" name="page" required></label><label class="ext-field"><span>Tags</span><input type="text" data-picker="tags" name="tags"></label><button>Save</button></form>` });
    await settle();
    const [page, tags] = frame.el.querySelectorAll<HTMLInputElement>("input:not([type=hidden])");
    const type = async (box: HTMLInputElement, value: string) => { box.focus(); box.value = value; box.dispatchEvent(new InputEvent("input", { bubbles: true })); await settle(); };
    const save = async () => { frame.el.querySelector("form")!.requestSubmit(); await settle(); };

    await type(tags, "garden");
    await save();
    expect([sent, frame.el.querySelector(".ext-field-error")?.textContent]).toEqual([[], "Pick a page"]);

    await type(page, "gar");
    page.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await save();
    expect(sent).toEqual([expect.objectContaining({ page: "p1", tags: ["garden"] })]);
  });

  describe("a form put back as it was", () => {
    const open = async (fields: string) => {
      const frame = inlineFrame("view");
      document.body.append(frame.el);
      onTestFinished(() => { frame.destroy(); frame.el.remove(); });
      connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: async () => [{ value: "garden", label: "garden" }], act: () => {} });
      const draw = async (html: string) => { frame.post({ t: "render", path: "ana", html: `<form data-action="log" data-guard>${html}</form>` }); await settle(); };
      await draw(fields);
      const field = () => frame.el.querySelector<HTMLInputElement>("textarea, input:not([type=hidden])")!;
      const type = async (value: string) => { field().focus(); field().value = value; field().dispatchEvent(new InputEvent("input", { bubbles: true })); await settle(); };
      return { frame, draw, field, type, unsaved: () => frame.el.hasAttribute("data-unsaved") };
    };

    it("no longer counts as unsaved", async () => {
      const { type, unsaved } = await open(`<textarea name="summary"></textarea>`);
      await type("T");
      expect(unsaved()).toBe(true);
      await type("");
      expect(unsaved()).toBe(false);
    });

    it("counts as unsaved when it has the text from before the last save", async () => {
      const { draw, type, field, unsaved } = await open(`<input name="title" value="Lunch">`);
      field().blur();
      await draw(`<input name="title" value="Dinner">`);
      await type("Lunch");
      expect(unsaved()).toBe(true);
      await type("Dinner");
      expect(unsaved()).toBe(false);
    });

    it("counts as unsaved when it has the text from before a save that the person typed through", async () => {
      const { frame, draw, type, field, unsaved } = await open(`<input name="title" value="Lunch">`);
      await type("Dinner");
      frame.el.querySelector("form")!.requestSubmit();
      await type("Dinner at 7");
      await draw(`<input name="title" value="Dinner">`);
      expect([field().value, unsaved()]).toEqual(["Dinner at 7", true]);
      await type("Lunch");
      expect(unsaved()).toBe(true);
      await type("Dinner");
      expect(unsaved()).toBe(false);
    });

    it("counts as unsaved while a tag box has text or another tag", async () => {
      const { frame, type, field, unsaved } = await open(`<input name="tags" data-picker="tags" value="">`);
      await type("gar");
      expect(unsaved()).toBe(true);
      await type("");
      expect(unsaved()).toBe(false);
      frame.el.querySelector("[role=option]")!.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
      await settle();
      expect([frame.el.querySelector(".chip")!.textContent, field().value, unsaved()]).toEqual(["garden×", "", true]);
    });

    it("counts as unsaved while a number box has text that is no number", async () => {
      const { field, unsaved } = await open(`<input type="number" name="amount" value="">`);
      // The browser reports such text as an empty value.
      Object.defineProperty(field(), "validity", { value: { badInput: true, valid: false } });
      field().dispatchEvent(new InputEvent("input", { bubbles: true }));
      await settle();
      expect(unsaved()).toBe(true);
    });
  });
});
