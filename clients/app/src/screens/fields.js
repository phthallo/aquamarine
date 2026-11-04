import { h } from "../dom.js";

// The fields notes and tasks share: tags, category and a date. Both
// editors build these from here so they look and behave the same; tags and
// categories already used in the workspace are offered as suggestions.
//
// `values` is { tags: [], category: "", date: "" }; `date` is a label for
// the date field ("Due" for tasks, "Date" for notes). `onChange(key)` fires
// on every edit; `values()` on the result reads the fields back.
export function sharedFields(store, values, { prefix, date = "Date", onChange } = {}) {
  const inputs = {
    tags: h("input", { type: "text", value: (values.tags || []).join(", "), list: `${prefix}-tag-list`, autocomplete: "off" }),
    category: h("input", { type: "text", value: values.category || "", list: `${prefix}-category-list`, autocomplete: "off" }),
    date: h("input", { type: "date", value: values.date || "" })
  };
  const labels = { tags: "Tags", category: "Category", date };
  const fields = Object.entries(inputs).map(([key, input]) => {
    input.id = `${prefix}-${key}`;
    input.addEventListener("input", () => onChange?.(key));
    return h("div.field", [h("label", { for: input.id }, labels[key]), input]);
  });
  const lists = [
    h("datalist", { id: `${prefix}-tag-list` }, knownTags(store).map((t) => h("option", { value: t }))),
    h("datalist", { id: `${prefix}-category-list` }, knownCategories(store).map((c) => h("option", { value: c })))
  ];
  return {
    fields,
    lists,
    inputs,
    values: () => ({
      tags: splitTags(inputs.tags.value),
      category: inputs.category.value.trim(),
      date: inputs.date.value || ""
    })
  };
}

export function splitTags(text) {
  return [...new Set(text.split(",").map((t) => t.trim().replace(/^#/, "")).filter(Boolean))];
}

export function knownTags(store) {
  const names = new Set();
  for (const t of store.tasks.values()) for (const name of t.tags || []) names.add(name);
  for (const p of store.pages.values()) for (const name of p.tags || []) names.add(name);
  return [...names].sort();
}

export function knownCategories(store) {
  const names = new Set();
  for (const t of store.tasks.values()) if (t.category) names.add(t.category);
  for (const p of store.pages.values()) if (p.category) names.add(p.category);
  return [...names].sort();
}
