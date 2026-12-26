import { createSignal, For, Show } from "solid-js";
import { X } from "lucide-solid";
import type { AgentAccess, AgentLevel } from "../../types";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { Segmented } from "~/ui/segmented";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { Row } from "./row";

type AreaLevel = Exclude<AgentLevel, "full">;

const NAMES: Record<AgentLevel, string> = { none: "None", read: "Read", suggest: "Suggest", change: "Change", full: "Full access" };
const ORDER: AreaLevel[] = ["none", "read", "suggest", "change"];
const READS: AreaLevel[] = ["none", "read", "change"];
const ACTS: AreaLevel[] = ["none", "suggest", "change"];

// The areas and their levels, as AREAS in crates/aquamarine-server/src/access.rs.
// `asked`: the main level leaves the area at None.
const AREAS: { key: string; name: string; levels: AreaLevel[]; asked?: boolean }[] = [
  { key: "notes", name: "Notes", levels: ORDER },
  { key: "tasks", name: "Tasks", levels: ORDER },
  { key: "projects", name: "Projects", levels: ORDER },
  { key: "tags", name: "Tags", levels: READS },
  { key: "routines", name: "Routines", levels: ORDER },
  { key: "calendar", name: "Calendar", levels: ORDER },
  { key: "focus", name: "Focus", levels: READS },
  { key: "notifications", name: "Notifications", levels: READS },
  { key: "extensions", name: "Extensions", levels: ORDER },
  { key: "publishing", name: "Publishing", levels: ACTS, asked: true },
  { key: "workflows", name: "Workflows", levels: ACTS, asked: true },
  { key: "browser", name: "Browser tasks", levels: ["none", "change"], asked: true },
  { key: "workspace", name: "Workspace", levels: READS, asked: true },
  { key: "settings", name: "Settings", levels: READS, asked: true }
];
const KEY_AREAS = ["notes", "calendar", "extensions"];

export function LevelControl(props: { label: string; levels?: AgentLevel[]; value: AgentLevel; onChange: (level: AgentLevel) => void }) {
  return <Segmented label={props.label} options={(props.levels ?? ORDER).map((level) => [level, NAMES[level]] as const)} value={props.value} onChange={props.onChange} />;
}

export function accessWords(access: AgentAccess) {
  const n = Object.keys(access.areas).length;
  if (n && access.level === "none") return `Limited to ${n} ${n === 1 ? "area" : "areas"}`;
  return n ? `${NAMES[access.level]}, ${n} ${n === 1 ? "exception" : "exceptions"}` : NAMES[access.level];
}

export const reachesNothing = (access: AgentAccess) => access.level === "none" && Object.values(access.areas).every((level) => level === "none");

// What an outside agent may do: its level, then the areas that differ.
// `full`: offer the access of a token without a list, which also reaches
// every workspace. `extension`: an extension's name from its id.
export function AccessFields(props: { access: AgentAccess; full?: boolean; keys?: boolean | undefined; extension: (id: string) => string; onChange: (access: AgentAccess) => void }) {
  // Exceptions added here whose level isn't picked yet.
  const [added, setAdded] = createSignal<string[]>([]);
  const areas = () => AREAS.filter((a) => !props.keys || KEY_AREAS.includes(a.key));
  const base = (key: string): AreaLevel => {
    const area = AREAS.find((a) => a.key === key);
    if (!area || area.asked || props.access.level === "full") return "none";
    const main = ORDER.indexOf(props.access.level);
    return area.levels.filter((level) => ORDER.indexOf(level) <= main).at(-1) ?? "none";
  };
  const shown = () => {
    if (props.access.level === "full") return [];
    const keys = new Set([...Object.keys(props.access.areas), ...added()]);
    const single = [...keys].filter((key) => key.startsWith("extensions:")).sort();
    return [
      ...areas().filter((a) => keys.has(a.key)).map((a) => a.key),
      ...single
    ];
  };
  const nameOf = (key: string) => AREAS.find((a) => a.key === key)?.name ?? props.extension(key.slice("extensions:".length));
  const set = (key: string, level: AgentLevel) => props.onChange({ ...props.access, areas: { ...props.access.areas, [key]: level as AreaLevel } });
  const remove = (key: string) => {
    setAdded(added().filter((k) => k !== key));
    if (!(key in props.access.areas)) return;
    const { [key]: _, ...rest } = props.access.areas;
    props.onChange({ ...props.access, areas: rest });
  };
  const left = () => areas().filter((a) => !shown().includes(a.key));
  return (
    <>
      <Row label="Access">
        <LevelControl label="Access" levels={props.full ? [...ORDER, "full"] : ORDER} value={props.access.level}
          onChange={(level) => props.onChange({ level, areas: level === "full" ? {} : props.access.areas })} />
      </Row>
      <For each={shown()}>{(key) => (
        <Row label={nameOf(key)}>
          <div class="row agent-level">
            <LevelControl label={nameOf(key)} levels={AREAS.find((a) => a.key === key)?.levels ?? ORDER} value={props.access.areas[key] ?? base(key)} onChange={(level) => set(key, level)} />
            <IconButton size="sm" label={`Remove the exception for ${nameOf(key)}`} onClick={() => remove(key)}><X size={14} aria-hidden="true" /></IconButton>
          </div>
        </Row>
      )}</For>
      <Show when={props.access.level !== "full" && left().length}>
        <div class="row add">
          <DropdownMenu>
            <DropdownMenuTrigger as={Button} type="button" size="sm" variant="ghost" class="edge">Add exception</DropdownMenuTrigger>
            <DropdownMenuContent>
              <For each={left()}>{(a) => <DropdownMenuItem onSelect={() => setAdded([...added(), a.key])}>{a.name}</DropdownMenuItem>}</For>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </Show>
    </>
  );
}
