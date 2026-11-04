import { h, replace } from "../dom.js";
import { fmtDate, fmtTime } from "../format.js";
import { taskRow } from "./tasks.js";

export function todayScreen(store, nav) {
  const el = h("div.page");

  function draw() {
    const day = store.today;
    const date = day?.date ? new Date(`${day.date}T00:00:00`) : new Date();
    if (!day) {
      replace(el, header(date), h("div.empty", store.error ? store.error : "Loading"));
      return;
    }
    const next = day.next_task;
    const sections = [];
    if (next) {
      sections.push(h("div.next-up", { onclick: () => nav.task(next.id) }, [
        h("div", [h("div.label", "Next"), h("div.title", next.title)]),
        next.scheduled_at ? h("span.muted", { style: { marginLeft: "auto" } }, fmtTime(next.scheduled_at, store.timeFormat)) : null
      ]));
    }
    if (day.routines?.length) {
      sections.push(section("Routines", day.routines.map((r) =>
        h("button.routine-pill", { onclick: () => nav.routine(r.id) }, [
          h("span.icon", r.icon || "◷"),
          h("span", r.name),
          h("span.when", r.finish_by ? `by ${r.finish_by}` : "")
        ]))));
    }
    const timeline = [
      ...(day.events || []).map((e) => ({ at: e.starts_at, el: eventRow(e, store) })),
      ...(day.scheduled || []).map((t) => ({ at: t.scheduled_at, el: taskRow(store, t, { showTime: true }) }))
    ].sort((a, b) => (a.at || "").localeCompare(b.at || ""));
    sections.push(section("Schedule", timeline.length ? timeline.map((x) => x.el) : h("div.empty", "Nothing scheduled")));
    if (day.overdue?.length) sections.push(section("Overdue", day.overdue.map((t) => taskRow(store, t, { showDue: true })), day.overdue.length));
    if (day.due?.length) sections.push(section("Due today", day.due.map((t) => taskRow(store, t)), day.due.length));
    if (day.inbox_count) {
      sections.push(h("div.section", h("button.link", { onclick: () => nav.go("inbox") }, `${day.inbox_count} in inbox`)));
    }
    replace(el, header(date), sections);
  }

  function header(date) {
    return h("header", [h("h1", "Today"), h("span.sub", fmtDate(date))]);
  }

  draw();
  return { el, update: draw };
}

function eventRow(event, store) {
  return h("div.event", [
    h("span.time", event.all_day ? "all day" : fmtTime(event.starts_at, store.timeFormat)),
    h("span.bar"),
    h("span", event.title),
    event.location ? h("span.muted", ` · ${event.location}`) : null
  ]);
}

export function section(title, body, count) {
  return h("div.section", [h("h2", [title, count ? h("span.count", String(count)) : null]), body]);
}
