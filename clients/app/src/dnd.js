// Drag and drop between the workspace's parts. The payload stays in this
// module because dataTransfer data is unreadable until the drop; the
// MIME type alone says what kind of thing is in flight.
//
// Payloads: { type: "widget", side, index }, { type: "kind", kind },
// { type: "page", page_id }, { type: "task", task_id }, { type: "tab", index }.
// Task cards from the shared task views carry only the task MIME type.

export const TYPE = "application/x-aquamarine";
export const TASK_TYPE = "application/x-aquamarine-task";

let payload = null;

export function startDrag(e, data, label = "") {
  payload = data;
  e.dataTransfer.effectAllowed = "copyMove";
  e.dataTransfer.setData(TYPE, data.type);
  if (data.type === "task") e.dataTransfer.setData(TASK_TYPE, data.task_id);
  e.dataTransfer.setData("text/plain", label);
  document.documentElement.classList.add("layout-drag", `drag-${data.type}`);
}

export function endDrag() {
  payload = null;
  document.documentElement.className = document.documentElement.className.replace(/\blayout-drag\b|\bdrag-\w+/g, "").trim();
}

// What a dragover or drop event carries, or null for a foreign drag.
export function dragPayload(e) {
  const types = [...(e.dataTransfer?.types || [])];
  if (payload && types.includes(TYPE)) return payload;
  if (types.includes(TASK_TYPE)) {
    const id = e.type === "drop" ? e.dataTransfer.getData(TASK_TYPE) : null;
    return { type: "task", task_id: id };
  }
  return null;
}
