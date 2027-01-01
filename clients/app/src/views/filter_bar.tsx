import { createMemo } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import { FilterRow } from "~/ui/filter-row";
import { SearchField } from "~/ui/search-field";
import { partFields } from "./generic/filter_chips";
import { taskParts } from "./generic/filter_parts";
import { EMPTY_FILTER, normalizeFilter, type TaskFilter } from "./task_filters";

// The row of a task filter. `onChange` gets the whole filter after every
// edit, `field` the search field. Clear leaves the text, which the search
// field clears.
export function FilterBar(props: { store: Store; filter: unknown; tags?: string[]; onChange: (filter: TaskFilter) => void; lockedTag?: string | undefined; field?: (el: HTMLInputElement) => void; adding?: boolean | undefined }) {
  const store = useStore(props.store);
  const f = createMemo(() => normalizeFilter(props.filter));
  const parts = createMemo(() => {
    const { project_id, tag } = f();
    // The chosen project also where it is archived, and the chosen tag where nothing has it.
    const chosen = project_id && !store().projectList.some((p) => p.id === project_id) && store().projects.get(project_id);
    return taskParts({ projects: [...store().projectList, ...(chosen ? [chosen] : [])], tags: [...new Set([...(props.tags ?? []), ...(tag ? [tag] : [])])] })
      // On a tag's page the tag is the page's, not a choice.
      .filter((part) => props.lockedTag == null || part.key !== "tag")
      .map((part) => (part.key === "status" ? { ...part, off: EMPTY_FILTER.status } : part.key === "project_id" ? { ...part, gone: "Project: deleted" } : part));
  });
  const values = () => f() as unknown as Record<string, string>;
  const change = (next: Record<string, string>) => props.onChange(next as unknown as TaskFilter);
  return (
    <FilterRow fields={partFields(parts(), values, change)} adding={props.adding}
      onClear={() => props.onChange({ ...EMPTY_FILTER, tag: props.lockedTag ?? "", text: f().text })}
      search={<SearchField ref={(el) => props.field?.(el)} placeholder="Search" label="Search tasks" value={f().text} onValue={(text) => props.onChange({ ...f(), text })} />} />
  );
}
