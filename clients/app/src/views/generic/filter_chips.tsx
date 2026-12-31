import { For, Show } from "solid-js";
import { Plus } from "lucide-solid";
import { Button } from "~/ui/button";
import { Chip } from "~/ui/chip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { filterChips, type FilterPart } from "./filter_parts";

type Values = Record<string, string>;

// Words that no part of the filter reads, and what to do with them.
export interface UnreadWords { words: string; actions: { label: string; run: () => void }[] }

// A filter as chips, with a menu of the parts that aren't set.
export function FilterChips(props: { parts: readonly FilterPart[]; filter: Values; unread?: UnreadWords[]; onChange: (filter: Values) => void }) {
  let row!: HTMLDivElement;
  const chips = () => filterChips(props.parts, props.filter);
  const has = (key: string) => chips().some((chip) => chip.key === key);
  const open = () => props.parts.filter((p) => p.choices.length > 1 && (p.key === "by" ? has("when") && !props.filter.by : !has(p.key)));
  // Focuses the chip that is now at this place, else "Filter".
  const focus = (at: number) => queueMicrotask(() => row.querySelectorAll<HTMLElement>(":scope > .chip .chip-remove, :scope > button")[at]?.focus());
  const take = (at: number, chip: { without: Values }) => {
    props.onChange({ ...props.filter, ...chip.without });
    focus(at);
  };
  const act = (at: number, run: () => void) => {
    run();
    focus(chips().length + at);
  };
  return (
    <div ref={row} role="group" aria-label="Filters" class="flex flex-wrap items-center gap-1.5">
      <For each={chips()}>{(chip, at) => (
        <Chip size="md" tone={chip.known ? "neutral" : "warn"} class="[&>span]:truncate" title={chip.words} removable removeLabel={`Remove ${chip.words}`}
          onRemove={() => take(at(), chip)}>{chip.words}</Chip>
      )}</For>
      <For each={props.unread}>{(run, at) => (
        <DropdownMenu>
          <DropdownMenuTrigger as={Chip} size="md" tone="warn" onClick={() => {}} aria-label={`Not read: ${run.words}`} title={run.words}><span class="name">{run.words}</span></DropdownMenuTrigger>
          <DropdownMenuContent>
            <For each={run.actions}>{(action) => <DropdownMenuItem onSelect={() => act(at(), action.run)}>{action.label}</DropdownMenuItem>}</For>
          </DropdownMenuContent>
        </DropdownMenu>
      )}</For>
      <Show when={open().length}>
        <DropdownMenu>
          <DropdownMenuTrigger as={Button} size="sm" variant="ghost"><Plus size={16} aria-hidden="true" />Filter</DropdownMenuTrigger>
          <DropdownMenuContent>
            <For each={open()}>{(part) => (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>{part.label}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <For each={part.choices.filter(([value]) => value)}>{([value, name]) => (
                    <DropdownMenuItem onSelect={() => props.onChange({ ...props.filter, [part.key]: value })}>{name}</DropdownMenuItem>
                  )}</For>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}</For>
          </DropdownMenuContent>
        </DropdownMenu>
      </Show>
    </div>
  );
}
