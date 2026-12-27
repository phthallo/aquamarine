// A collection's fields and items grouped by one of them, shared by the
// app's saved views and ui.crud (extensions/ui.js). No imports: the
// sandbox loads it as a classic script, and it ships at startup, so keep
// it small. The app's other view helpers are in view_items.ts.

// A board's columns and a chart's bars; the rest join "Other".
export const VIEW_GROUP_LIMIT = 30;
export const VIEW_NONE = "";
const VIEW_PARTS = 8;

function viewHumanize(key) {
  const text = String(key).replace(/[_-]+/g, " ").trim();
  return text ? text[0].toUpperCase() + text.slice(1) : String(key);
}

// One field from a schema property, or null for one no view shows.
export function viewField(key, prop) {
  if (!prop || typeof prop !== "object") return null;
  const label = prop.title || viewHumanize(key);
  const input = prop["x-input"];
  if (input === "hidden") return null;
  if (input === "image" || input === "note") return { id: key, label, type: input };
  const options = (values, labels = {}) => values.map((v) => ({ value: String(v), label: labels[v] || String(v) }));
  if (Array.isArray(prop.enum)) return { id: key, label, type: "choice", options: options(prop.enum, prop["x-labels"]) };
  const type = Array.isArray(prop.type) ? prop.type.find((x) => x !== "null") : prop.type;
  if (type === "boolean") return { id: key, label, type };
  if (type === "integer" || type === "number") return { id: key, label, type: "number" };
  if (type === "array") {
    const items = prop.items || {};
    if (Array.isArray(items.enum)) return { id: key, label, type: "choices", options: options(items.enum, items["x-labels"]) };
    return !items.type || items.type === "string" ? { id: key, label, type: "list" } : null;
  }
  if (type !== "string" && type != null) return null;
  const format = { date: "date", "date-time": "datetime", uri: "url" }[prop.format];
  return { id: key, label, type: format || "text" };
}

export function fieldsOf(schema) {
  const props = (schema && schema.properties) || {};
  return Object.keys(props).map((key) => viewField(key, props[key])).filter(Boolean);
}

// The keys one value groups under: each of a list's, else one, else none.
function viewKeys(field, value) {
  if (["choices", "tags", "list"].includes(field.type)) {
    const list = Array.isArray(value) ? value.map(String).filter((v) => v.trim()) : [];
    return list.length ? [...new Set(list)] : [VIEW_NONE];
  }
  if (field.type === "boolean") return [value ? "true" : "false"];
  return value == null || String(value).trim() === "" ? [VIEW_NONE] : [String(value)];
}

function viewLabel(field, key, noneLabel) {
  if (key === VIEW_NONE) return noneLabel;
  if (field.type === "boolean") return key === "true" ? "Yes" : "No";
  const option = (field.options || []).find((o) => o.value === key);
  return option ? option.label : key;
}

// Items by `field`: a choice's options in order (empty ones too, to drop
// on), then other values by size, then items with none. Past the limit,
// the smallest join one "Other" group, which takes no drops.
export function groupItems(items, field, get, { noneLabel = "None", keepEmpty = true } = {}) {
  const groups = new Map();
  const add = (key) => {
    if (!groups.has(key)) groups.set(key, { key, label: viewLabel(field, key, noneLabel), items: [], other: false });
    return groups.get(key);
  };
  const fixed = (field.options || []).map((o) => o.value).concat(field.type === "boolean" ? ["true", "false"] : []);
  if (keepEmpty) fixed.forEach(add);
  for (const item of items) for (const key of viewKeys(field, get(item, field.id))) add(key).items.push(item);
  const all = [...groups.values()];
  const free = all.filter((g) => !fixed.includes(g.key) && g.key !== VIEW_NONE)
    .sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label));
  let out = [...fixed.filter((k) => groups.has(k)).map((k) => groups.get(k)), ...free];
  if (out.length > VIEW_GROUP_LIMIT) {
    const other = { key: "\u0000other", label: "Other", items: [], other: true };
    for (const g of out.splice(VIEW_GROUP_LIMIT - 1)) for (const item of g.items) if (!other.items.includes(item)) other.items.push(item);
    out.push(other);
  }
  const none = groups.get(VIEW_NONE);
  if (none && (none.items.length || keepEmpty)) out.push(none);
  return out;
}

// A value as one line of text.
export function valueText(field, value) {
  if (value == null || value === "") return "";
  if (field.type === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.map((v) => viewLabel(field, String(v), "")).filter(Boolean).join(", ");
  return field.type === "choice" ? viewLabel(field, String(value), "") : String(value);
}

// A layout with only the parts and choices a view can draw, or null when it
// is none. With `fields`, parts of a field that is gone or of the wrong type
// are left out too. Rows are one level deep.
export function cleanLayout(raw, fields) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.parts)) return null;
  const pick = (value, choices) => (choices.includes(value) ? value : choices[0]);
  let left = VIEW_PARTS;
  const clean = (list, inRow) => list.flatMap((p) => {
    if (!p || typeof p !== "object") return [];
    if (p.part === "row") {
      const parts = !inRow && Array.isArray(p.parts) ? clean(p.parts, true) : [];
      return parts.length ? [{ part: "row", parts }] : [];
    }
    const field = typeof p.field === "string" && (fields ? fields.find((f) => f.id === p.field) : {});
    const out = p.part === "title" ? { part: "title" }
      : p.part === "picture" && field && (!fields || field.type === "image") ? { part: "picture", field: p.field, shape: pick(p.shape, ["wide", "square", "tall"]) }
      : p.part === "field" && field && field.type !== "image" ? { part: "field", field: p.field, as: p.as === "bar" && (!fields || field.type === "number") ? "bar" : "text", label: p.label === true }
      : null;
    return out && left-- > 0 ? [out] : [];
  });
  const arrange = ["list", "shelf", "days"].includes(raw.arrange) && { arrange: raw.arrange };
  return { ...arrange, size: pick(raw.size, ["medium", "small", "large"]), parts: clean(raw.parts, false) };
}
