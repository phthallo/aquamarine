import { h } from "../dom.js";
import { splitTags, knownTags, knownCategories } from "./shared_fields";

export { splitTags };

// The DOM version of the shared fields, kept for the page editor until it
// moves to Solid; the task editor uses the components in shared_fields.tsx.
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
