import { h, replace } from "../dom.js";
import { taskRow } from "./tasks.js";
import { section } from "./today.js";

export function inboxScreen(store, nav) {
  const el = h("div.page");
  function draw() {
    const inbox = store.inbox;
    const planned = store.openTasks.filter((t) => t.status === "planned");
    replace(el,
      h("header", [h("h1", "Inbox"), h("div.actions", h("button.btn.small", { onclick: () => nav.capture() }, "Capture"))]),
      inbox.length ? inbox.map((t) => taskRow(store, t, { showDue: true })) : h("div.empty", "Inbox is empty"),
      planned.length ? section("Planned", planned.map((t) => taskRow(store, t, { showDue: true })), planned.length) : null
    );
  }
  draw();
  return { el, update: draw };
}
