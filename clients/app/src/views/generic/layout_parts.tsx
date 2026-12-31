import { Index, Show, createMemo, createSignal } from "solid-js";
import { ChevronDown, ChevronUp, Plus, X } from "lucide-solid";
import { Button } from "~/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { IconButton } from "~/ui/icon-button";
import { focusAfterRemove } from "~/ui/repeat_rows";
import { flatParts, nestedParts, type FlatPart } from "./layout";
import { Setting } from "./setting";
import { humanize } from "./sources";
import type { Part, ViewField } from "./types";

const MAX_PARTS = 8;
const SHAPES = [{ id: "wide", label: "Wide" }, { id: "square", label: "Square" }, { id: "tall", label: "Tall" }];
const FORMS = [{ id: "text", label: "Text" }, { id: "bar", label: "Bar" }];

// A layout's parts in Display, in order: each moves up and down and can be
// removed, and pressing its name shows its own settings.
export function LayoutParts(props: { parts: Part[]; fields: ViewField[]; title?: string | undefined; shape: "wide" | "square" | "tall"; onChange: (parts: Part[]) => void }) {
  let list!: HTMLDivElement;
  let add: HTMLButtonElement | undefined;
  const flat = createMemo(() => flatParts(props.parts));
  const [open, setOpen] = createSignal<number | null>(null);
  const save = (next: FlatPart[]) => props.onChange(nestedParts(next));
  const patch = (at: number, change: Partial<FlatPart>) => save(flat().map((p, i) => (i === at ? { ...p, ...change } as FlatPart : p)));
  const field = (p: FlatPart) => (p.part === "title" ? undefined : props.fields.find((f) => f.id === p.field));
  // A field that is gone keeps its row, to remove it.
  const name = (p: FlatPart) => (p.part === "title" ? props.title ?? "Title" : field(p)?.label ?? humanize(p.field));
  const buttons = (kind: string) => [...list.querySelectorAll<HTMLButtonElement>(`[data-do="${kind}"]`)];
  const move = (at: number, by: 1 | -1) => {
    const next = [...flat()];
    // The line breaks stay where they are, and only the parts trade places.
    [next[at], next[at + by]] = [{ ...next[at + by], beside: next[at].beside }, { ...next[at], beside: next[at + by].beside }];
    const shown = open();
    setOpen(shown === at ? at + by : shown === at + by ? at : shown);
    save(next);
    const same = buttons(by < 0 ? "up" : "down")[at + by];
    (same?.disabled ? buttons(by < 0 ? "down" : "up")[at + by] : same)?.focus();
  };
  const remove = (at: number) => {
    const next = flat().filter((_, i) => i !== at);
    // The part after one that began a line begins it now.
    if (next[at] && !flat()[at].beside) next[at] = { ...next[at], beside: false };
    setOpen(null);
    save(next);
    // With one part left its button is off, so the focus goes to Add.
    focusAfterRemove(buttons("remove").filter((b) => !b.disabled), Math.min(at, next.length - 1), add);
  };
  const missing = createMemo((): { label: string; part: FlatPart }[] => {
    const has = new Set(flat().map((p) => (p.part === "title" ? "title" : p.field)));
    return [
      ...(has.has("title") ? [] : [{ label: props.title ?? "Title", part: { part: "title", beside: false } as const }]),
      ...props.fields.filter((f) => f.id !== "title" && !has.has(f.id)).map((f) => ({
        label: f.label,
        part: f.type === "image" ? { part: "picture", field: f.id, shape: props.shape, beside: false } as const : { part: "field", field: f.id, as: "text", label: false, beside: false } as const
      }))
    ];
  });
  return (
    <div class="gview-parts" role="group" aria-label="Parts" ref={list}>
      <Index each={flat()}>{(p, i) => (
        <>
          <div class="gview-part">
            <Show when={p().part !== "title" || i > 0} fallback={<span class="gview-part-name">{name(p())}</span>}>
              <button type="button" class="gview-part-name" aria-expanded={open() === i} onClick={() => setOpen(open() === i ? null : i)}>{name(p())}</button>
            </Show>
            <IconButton data-do="up" label={`Move ${name(p())} up`} disabled={i === 0} onClick={() => move(i, -1)}><ChevronUp size={16} /></IconButton>
            <IconButton data-do="down" label={`Move ${name(p())} down`} disabled={i === flat().length - 1} onClick={() => move(i, 1)}><ChevronDown size={16} /></IconButton>
            <IconButton data-do="remove" label={`Remove ${name(p())}`} disabled={flat().length === 1} onClick={() => remove(i)}><X size={16} /></IconButton>
          </div>
          <Show when={open() === i && (p().part !== "title" || i > 0)}>
            <div class="gview-part-settings">
              <Show when={p().part === "picture"}>
                <Setting label="Shape" value={(p() as { shape: string }).shape} options={SHAPES} onChange={(v) => patch(i, { shape: v } as Partial<FlatPart>)} />
              </Show>
              <Show when={field(p())?.type === "number"}>
                <Setting label="Show as" value={(p() as { as: string }).as} options={FORMS} onChange={(v) => patch(i, { as: v } as Partial<FlatPart>)} />
              </Show>
              <Show when={p().part === "field" && field(p())?.type !== "boolean"}>
                <label><input type="checkbox" checked={(p() as { label: boolean }).label} onChange={(e) => patch(i, { label: e.currentTarget.checked })} />Field name</label>
              </Show>
              <Show when={i > 0}>
                <label><input type="checkbox" checked={p().beside} onChange={(e) => patch(i, { beside: e.currentTarget.checked })} />Same line</label>
              </Show>
            </div>
          </Show>
        </>
      )}</Index>
      <Show when={flat().length < MAX_PARTS && missing().length}>
        <DropdownMenu>
          <DropdownMenuTrigger as={Button} variant="ghost" size="sm" class="gview-part-add" ref={(el: HTMLButtonElement) => { add = el; }}><Plus size={16} aria-hidden="true" />Add</DropdownMenuTrigger>
          <DropdownMenuContent>
            <Index each={missing()}>{(m) => <DropdownMenuItem onSelect={() => save([...flat(), m().part])}>{m().label}</DropdownMenuItem>}</Index>
          </DropdownMenuContent>
        </DropdownMenu>
      </Show>
    </div>
  );
}
