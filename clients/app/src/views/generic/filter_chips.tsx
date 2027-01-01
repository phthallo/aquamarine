import { Show } from "solid-js";
import { FilterChoice, type FilterField } from "~/ui/filter-row";
import { filterChips, type FilterPart } from "./filter_parts";

type Values = Record<string, string>;

// The parts of a filter as the fields of a row. "by" is in the menu of the
// days. `text`: the row has no search field, so the text has a chip.
export function partFields(parts: readonly FilterPart[], filter: () => Values, onChange: (filter: Values) => void, text = false): FilterField[] {
  const now = filter();
  const chips = filterChips(parts, now);
  const set = (values: Values) => onChange({ ...filter(), ...values });
  const fields = parts.filter((part) => part.plain || part.key !== "by").map((part): FilterField => {
    const chip = chips.find((c) => c.key === part.key);
    const own = part.plain ? "" : part.key;
    const days = own === "when";
    return {
      key: part.key, label: part.label, choices: part.choices, chip, single: own === "made_by",
      value: days && (now.from || now.to) ? "dates" : now[part.key] || (own === "status" ? part.off ?? "all" : ""),
      pick: (value) => set(days ? { when: value, from: "", to: "", by: value && (filter().by ?? "") } : { [part.key]: value }),
      clear: () => set(chip?.without ?? {}),
      ...(days && { more: (close) => <Days by={parts.find((p) => p.key === "by")!} filter={filter()} set={set} close={close} /> })
    };
  });
  const words = text && chips.find((c) => c.key === "text");
  return words ? [...fields, { key: "text", label: "Contains", choices: [], value: now.text!, chip: words, pick: () => {}, clear: () => set(words.without) }] : fields;
}

// Which day is meant, once one is chosen, and the first and last date.
function Days(props: { by: FilterPart; filter: Values; set: (values: Values) => void; close: () => void }) {
  // Kept while a date is typed anew.
  let by = props.filter.by;
  const date = (patch: Values) => {
    by = props.filter.by || by;
    const next = { when: "", from: props.filter.from ?? "", to: props.filter.to ?? "", ...patch };
    props.set({ ...next, by: (next.from || next.to) && (by ?? "") });
  };
  return (
    <>
      <Show when={props.filter.when || props.filter.from || props.filter.to}>
        <hr />
        {props.by.choices.map(([value, name]) => <FilterChoice pressed={(props.filter.by ?? "") === value} onPick={() => { props.close(); props.set({ by: value }); }}>{name}</FilterChoice>)}
      </Show>
      <hr />
      <label><span>From</span><input type="date" value={props.filter.from ?? ""} onChange={(e) => date({ from: e.currentTarget.value })} /></label>
      <label><span>To</span><input type="date" value={props.filter.to ?? ""} onChange={(e) => date({ to: e.currentTarget.value })} /></label>
    </>
  );
}
