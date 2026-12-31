import type { Store } from "../../store";
import { defaultPick } from "../../collections";
import { hostFor } from "../../extensions/hosts";
import { fieldsOf } from "./model.js";
import type { ViewPatch } from "./saved";
import type { ViewSource } from "./types";

// The settings a new view of `source` starts with, so every kind shows
// something before the member picks fields.
export function defaultsFor(store: Store, source: ViewSource): ViewPatch {
  if (source.kind === "tasks") return { group: "column", date: "day", columns: ["day", "project", "priority"], subtitle: "project", filter: { status: "open" } };
  if (source.kind === "notes") return { group: "folder", date: "edited", columns: ["folder", "tags", "edited"], subtitle: "folder" };
  if (source.kind === "events") return { group: "tags", date: "starts_at", end: "ends_at", columns: ["starts_at", "location"], subtitle: "location" };
  const entry = hostFor(store)?.collections().find((c) => c.extensionId === source.extension && c.collection === source.collection);
  const fields = entry ? fieldsOf(entry.schema) : [];
  const first = (type: string) => fields.find((f) => f.type === type)?.id;
  const hidden = fields.filter((f) => f.type === "boolean" && defaultPick(f.id));
  return {
    ...(hidden.length && { filter: Object.fromEntries(hidden.map((f) => [f.id, defaultPick(f.id)])) }),
    group: first("choice") ?? first("boolean") ?? "tags",
    date: first("date") ?? first("datetime"),
    image: first("image"),
    subtitle: fields.find((f) => f.type === "text" && f.id !== entry?.title)?.id,
    columns: fields.filter((f) => f.type !== "image" && f.id !== entry?.title).slice(0, 4).map((f) => f.id)
  };
}
