// Things 3 in its JSON format (culturedcode.com/things/support/articles/2803573):
// a list of "to-do" and "project" objects, each with "attributes", as a .json
// file or a things:///json?data= link saved as text. Projects become
// projects, to-dos tasks, checklist items subtasks, deadlines due dates, a
// "when" date a snooze until that day, and an area a tag. Canceled to-dos
// are skipped; headings are not kept.
import { clip, decodeText, extensionOf } from "./source";
import { emptyPreview, type Importer, type PlannedTask } from "./types";

interface Item { type?: string; attributes?: Record<string, unknown> }

const DAY = /^(\d{4}-\d{2}-\d{2})/;

function parse(bytes: Uint8Array): Item[] | null {
  let text = decodeText(bytes)?.trim();
  if (!text) return null;
  const link = /^things:\/\/\/json\?(?:.*&)?data=([^&]*)/.exec(text);
  if (link) {
    try { text = decodeURIComponent(link[1].replace(/\+/g, " ")); } catch { return null; }
  }
  try {
    const value = JSON.parse(text);
    const list = Array.isArray(value) ? value : [value];
    return list.every((i) => i && typeof i === "object" && typeof i.type === "string" && i.attributes && typeof i.attributes === "object") && list.some((i) => i.type === "to-do" || i.type === "project")
      ? (list as Item[])
      : null;
  } catch {
    return null;
  }
}

const str = (value: unknown) => (typeof value === "string" ? value : "");
const strings = (value: unknown) => (Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : []).map((v) => String(v).trim()).filter(Boolean);
const tag = (name: string) => name.trim().replace(/\s+/g, "-");

export const things: Importer = {
  id: "things",
  name: "Things",
  detect: (source) => (source.files.some((f) => ["json", "txt"].includes(extensionOf(f.path)) && parse(f.bytes)) ? 5 : 0),
  preview(source) {
    const preview = emptyPreview("Things");
    preview.rejected.push(...source.rejected);
    let n = 0;
    const key = () => `things-${++n}`;
    const projects = new Map<string, string>();
    const todo = (item: Item, path: string, project?: string, area?: string): PlannedTask | null => {
      const a = item.attributes!;
      const title = clip(str(a.title));
      if (!title) { preview.rejected.push({ path, reason: "no-title" }); return null; }
      if (a.canceled === true) { preview.rejected.push({ path: `${path} › ${title}`, reason: "canceled" }); return null; }
      const list = str(a.list).trim();
      const listed = !project && list ? projects.get(list.toLowerCase()) : undefined;
      const when = DAY.exec(str(a.when))?.[1];
      const deadline = DAY.exec(str(a.deadline))?.[1];
      const checklist = (Array.isArray(a["checklist-items"]) ? (a["checklist-items"] as Item[]) : [])
        .map((c) => ({ title: clip(str(c?.attributes?.title)), done: c?.attributes?.completed === true }))
        .filter((c) => c.title);
      return {
        key: key(),
        title,
        ...(str(a.notes).trim() && { notes: str(a.notes).replace(/\r\n?/g, "\n").trim() }),
        ...(deadline && { due_on: deadline }),
        ...(when && { snoozed_until: new Date(`${when}T00:00:00`).toISOString() }),
        ...(a.completed === true && { done: true }),
        tags: [...new Set([...strings(a.tags), ...(area ? [area] : []), ...(list && !listed && !project ? [list] : [])].map(tag))],
        ...((project ?? listed) ? { project: (project ?? listed)! } : {}),
        checklist
      };
    };
    for (const file of source.files) {
      const items = parse(file.bytes);
      if (!items) continue;
      // Projects first, so a to-do's "list" can name one listed after it.
      for (const item of items) {
        if (item.type !== "project") continue;
        const name = clip(str(item.attributes!.title));
        if (!name) { preview.rejected.push({ path: file.path, reason: "no-title" }); continue; }
        if (item.attributes!.canceled === true) { preview.rejected.push({ path: `${file.path} › ${name}`, reason: "canceled" }); continue; }
        const k = key();
        projects.set(name.toLowerCase(), k);
        preview.projects.push({ key: k, name });
        const area = str(item.attributes!.area).trim();
        for (const child of Array.isArray(item.attributes!.items) ? (item.attributes!.items as Item[]) : []) {
          if (child?.type !== "to-do" || !child.attributes) continue;
          const task = todo(child, file.path, k, area || undefined);
          if (task) preview.tasks.push(task);
        }
      }
      for (const item of items) {
        if (item.type !== "to-do") continue;
        const task = todo(item, file.path);
        if (task) preview.tasks.push(task);
      }
    }
    return preview;
  }
};
