import { For, Show, createMemo } from "solid-js";
import type { MetaPart } from "./task_meta";
import type { Store } from "../store";
import type { TaskSource } from "../types";
import { SourceOpen } from "~/ui/source-line";
import { tip } from "~/ui/tip";

// The parts of taskMeta, plus a plain text part (such as the task a subtask
// is in) and the journal entry the task came from, which opens it.
export type MetaItem = MetaPart | { kind: "text"; text: string } | { kind: "source"; text: string; onOpen: () => void };

const isDay = (p: MetaItem) => p.kind === "planned" || p.kind === "due";

// The right end of a task row: its days, and under them the way to the page
// outside that the task came from.
export function RowEnd(props: { store: Store | undefined; parts: MetaItem[]; source: TaskSource | null | undefined }) {
  const days = createMemo(() => props.parts.filter(isDay));
  return (
    <Show when={days().length || props.source?.url}>
      <div class="row-end"><For each={days()}>{part}</For><SourceOpen store={props.store} source={props.source} /></div>
    </Show>
  );
}

// The quiet line under a task's title in note task rows and Lists rows:
// plain text parts with a dot before the project, without the days (RowEnd). Separators come from CSS,
// so a part hidden by a narrow pane takes its separator with it.
export function TaskMetaLine(props: { parts: MetaItem[]; hideProject?: boolean | undefined; maxTags?: number | undefined; class?: string }) {
  const shown = createMemo(() => {
    let tags = 0;
    const max = props.maxTags ?? Infinity;
    return props.parts.filter((p) => (p.kind === "project" ? !props.hideProject : p.kind === "tag" ? tags++ < max : !isDay(p)));
  });
  return (
    <Show when={shown().length}>
      <div class={props.class ? `meta-line ${props.class}` : "meta-line"}>
        <For each={shown()}>{(p) => part(p)}</For>
      </div>
    </Show>
  );
}

export function ProjectName(props: { project: Extract<MetaPart, { kind: "project" }>["project"] }) {
  return (
    <span class="project-link" data-project={props.project.id} data-ref={`project:${props.project.id}`} ref={(el) => tip(el, () => props.project.name)}>
      <span class={props.project.color ? `dot c-${props.project.color}` : "dot"} /><span class="name">{props.project.name}</span>
    </span>
  );
}

function part(p: MetaItem) {
  switch (p.kind) {
    case "planned": return <span class={p.late ? "vday late" : "vday"}>{p.text}</span>;
    case "due": return <span class={p.late ? "vday due late" : "vday due"}>{p.text}</span>;
    case "subtasks": return <span ref={(el) => tip(el, () => "Subtasks done")}>{p.text}</span>;
    case "project": return <ProjectName project={p.project} />;
    case "tag": return <span class="tag-link" data-tag={p.tag}>#{p.tag}</span>;
    case "source": return <button type="button" class="meta-source" ref={(el) => tip(el, () => "Open the journal entry")} onClick={(e) => { e.stopPropagation(); p.onOpen(); }}>{p.text}</button>;
    default: return <span>{p.text}</span>;
  }
}
