// Dragging a note, task, event, project or routine onto a canvas makes a
// card for it where it lands, and so does a record or the text of an AI
// answer dragged out of the answer. Uses dnd.ts's pointer drags, so the page tree,
// task lists, the calendar and the Links widget all drop here unchanged.

import { dropInto, type Payload } from "../../dnd";
import type { Store } from "../../store";
import type { CanvasNode } from "../model";
import type { SurfaceApi } from "../surface";
import { pageCard, projectCard, recordCard } from "./resolve";
import { answerBlockText, answerCard, answerCardText } from "../ai";

// The card a drop of `payload` at canvas point `at` makes, or null when it
// makes none: a folder, a deleted record, or the canvas itself.
export function cardFor(store: Store, payload: Payload, at: { x: number; y: number }, canvasId: string | null): CanvasNode | null {
  switch (payload.type) {
    case "page": {
      const page = store.pages.get(payload.page_id);
      if (!page || page.archived_at || page.id === canvasId || (page.kind && page.kind !== "page" && page.kind !== "canvas")) return null;
      return pageCard(page, store.pages, at);
    }
    case "task": {
      const task = payload.task_id ? store.tasks.get(payload.task_id) : null;
      return task ? recordCard("task", task.id, task.title, at) : null;
    }
    case "event": {
      const event = store.cachedEvents().find((e) => e.id === payload.event_id);
      return event ? recordCard("event", event.id, event.title, at) : null;
    }
    case "project": {
      const project = store.projects.get(payload.project_id);
      return project ? projectCard(store, project.id, project.name, at) : null;
    }
    case "routine": {
      const routine = store.routines.get(payload.routine_id);
      return routine ? recordCard("routine", routine.id, routine.name, at) : null;
    }
    case "answer": {
      const run = store.ai.threads.flatMap((t) => t.runs).find((r) => r.id === payload.run_id);
      const text = run && answerBlockText(run, payload.block);
      return run && text ? answerCard(answerCardText(run.prompt, text), at) : null;
    }
    case "record": {
      if (payload.kind !== "note") return recordCard(payload.kind, payload.id, (payload.kind === "task" ? store.tasks.get(payload.id)?.title : null) || payload.title, at);
      const page = store.pages.get(payload.id);
      return page && !page.archived_at && page.id !== canvasId ? pageCard(page, store.pages, at) : null;
    }
    default:
      return null;
  }
}

// Makes the surface a drop target. Returns the unregister.
export function acceptDrops(store: Store, api: SurfaceApi, canvasId: string | null, readOnly: () => boolean) {
  const at = (e: MouseEvent) => api.toCanvas(e.clientX, e.clientY);
  return dropInto(api.root, {
    accepts: (payload, e) => !readOnly() && cardFor(store, payload, at(e), canvasId) != null,
    drop: (payload, e) => {
      const node = cardFor(store, payload, at(e), canvasId);
      if (node) api.add([node]);
    }
  });
}
