import { createEffect, createSignal, createUniqueId, onMount, For, Show, type JSX } from "solid-js";
import { ChevronLeft, ChevronRight, Ellipsis } from "lucide-solid";
import { Dynamic } from "solid-js/web";
import type { Icon } from "../../actions/action";
import { Button } from "~/ui/button";
import { FormActions as Actions } from "~/ui/form-actions";
import { EmptyState } from "~/ui/empty-state";
import { IconButton } from "~/ui/icon-button";
import { Switch as Toggle, SwitchControl, SwitchThumb } from "~/ui/switch";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { attempt, EditedSince, notice, undoNote } from "../../notify";
import { confirm } from "../confirm";
import { ownMenu } from "../../menu_target";
import "../../styles/later/settings_screen.css";

export type MenuAction = { label: string; run: () => void; disabled?: boolean; title?: string | undefined; glyph?: Icon };

// The less used actions of a list entry, behind one button. With an icon on
// one of them, the others keep its room.
export function MoreMenu(props: { label: string; actions: (MenuAction | false | null | undefined)[] }) {
  const actions = () => props.actions.filter((a): a is MenuAction => !!a);
  // Right-clicking the entry opens the same actions at the pointer.
  const onRow = (button: HTMLElement) => onMount(() => {
    const row = button.parentElement?.closest(".row, li, tr");
    if (row) ownMenu(row, actions);
  });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger as={Button} ref={onRow} size="sm" variant="ghost" class="more" aria-label={props.label} title={props.label}>
        <Ellipsis size={16} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <For each={actions()}>{(a) => (
          <DropdownMenuItem {...(a.disabled !== undefined && { disabled: a.disabled })} title={a.title} onSelect={() => a.run()}>
            <Show when={actions().some((other) => other.glyph)}><Show when={a.glyph} fallback={<span class="size-4 shrink-0" aria-hidden="true" />}>{(glyph) => <Dynamic component={glyph()} size={16} aria-hidden="true" />}</Show></Show>{a.label}
          </DropdownMenuItem>
        )}</For>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// An add form that stays closed until its button is pressed. `open` is
// owned by the caller, which also opens it to edit an entry.
export function AddForm(props: { label: string; open: boolean; onOpen: () => void; disabled?: boolean; title?: string; children: JSX.Element }) {
  return (
    <Show when={props.open} fallback={
      <div class="row add"><Button size="sm" variant="outline" disabled={props.disabled} title={props.title} onClick={() => props.onOpen()}>{props.label}</Button></div>
    }>{props.children}</Show>
  );
}

// After an add: a note with Undo, which takes the new entry out again, but not
// once one of its `keys` was edited since, here or on another device: `read`
// asks the server for the entries.
export function undoAdd<T extends { id: string }>(text: string, remove: () => Promise<unknown>, edits?: { made: T; keys: (keyof T)[]; read: () => Promise<T[]> }) {
  const parts = (entry: T) => JSON.stringify(edits!.keys.map((key) => entry[key] ?? null));
  // Read now: a row can change its entry in place.
  const made = edits && parts(edits.made);
  undoNote(text, async () => {
    const now = edits && (await edits.read()).find((entry) => entry.id === edits.made.id);
    if (now && parts(now) !== made) throw new EditedSince("undo");
    await attempt(remove);
  });
}

// Shown on controls that stay disabled while "Use AI" is off.
export const NEEDS_AI = "Turn on Use AI first.";

export function Field(props: { label: string; children: JSX.Element }) {
  return <label class="field"><span class="label">{props.label}</span>{props.children}</label>;
}

// Beside a form's buttons and under its row in a list. The status stays in the
// page while empty, or a screen reader would not say it when it fills.
export const UNSAVED = "Unsaved edits";
export const UnsavedStatus = (props: { unsaved: boolean }) => <span class="hint" role="status">{props.unsaved ? UNSAVED : ""}</span>;

// The buttons of a form in Settings: smaller, with its unsaved edits named
// before them, and a third action at the left end.
export function FormActions(props: { submit: string; unsaved?: boolean | undefined; onCancel: () => void; start?: JSX.Element }) {
  return <Actions size="sm" submit={props.submit} onCancel={props.onCancel} start={<>
    {props.start}
    <Show when={props.unsaved !== undefined}><UnsavedStatus unsaved={!!props.unsaved} /></Show>
  </>} />;
}

// A token, secret or command with a button that copies it. `copy` names the
// button where there are more than one.
export function Secret(props: { value: string; copy?: string }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(props.value);
      notice({ text: "Copied" });
    } catch {
      notice({ kind: "failed", text: "Could not copy. Select the text and copy it by hand." });
    }
  }
  return (
    <div class="secret">
      <div class="token">{props.value}</div>
      <Button size="sm" variant="outline" aria-label={props.copy} onClick={copy}>Copy</Button>
    </div>
  );
}

// One settings line: a label with an optional hint on the left, the control
// on the right. `block` stacks them for wide controls. `for` names the
// control's id; its label then gets the id `<for>-label` for grouped
// controls to point at with aria-labelledby. `clamp` cuts the hint to two
// lines; the whole text stays in the DOM and in its title.
// `detail`: a second grey line under the hint.
export function Row(props: { label: JSX.Element; hint?: string | null | undefined; clamp?: boolean; block?: boolean | undefined; for?: string | undefined; ref?: (el: HTMLDivElement) => void; detail?: JSX.Element; children?: JSX.Element }) {
  return (
    <div class={props.block ? "row block" : "row"} ref={props.ref}>
      <div>
        <label for={props.for} id={props.for ? `${props.for}-label` : undefined}>{props.label}</label>
        <Show when={props.hint}><div class={props.clamp ? "hint clamp" : "hint"} title={props.clamp ? props.hint! : undefined}>{props.hint}</div></Show>
        <Show when={props.detail}>{(detail) => <div class="hint">{detail()}</div>}</Show>
      </div>
      {props.children}
    </div>
  );
}

// A section's last group: one destructive action whose confirmation says
// what it does.
export function DangerRow(props: { label: string; onClick: () => void }) {
  return (
    <div class="group">
      <div class="row">
        <Button size="sm" variant="danger-quiet" class="edge" onClick={() => props.onClick()}>{props.label}</Button>
      </div>
    </div>
  );
}

// A section's list, read on mount: null until it arrives, with the error
// message when it failed. `load` reads it again; a failure then keeps the
// list shown and reports in a note.
export function useLoad<T>(read: () => Promise<T>) {
  const [value, setValue] = createSignal<T | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  async function load() {
    setError(null);
    try {
      const next = await read();
      setValue(() => next);
    } catch (e) {
      const message = (e as Error)?.message || "That didn't work. Try again.";
      if (value() === null) setError(message);
      else notice({ kind: "failed", text: message });
    }
  }
  onMount(load);
  return { value, setValue, error, load };
}

// The line a section shows until its list arrives, or with a way to retry
// when it failed to load.
export function LoadState(props: { error: string | null; retry: () => void }) {
  return (
    <Show when={props.error} fallback={<div class="row loading" role="status">Loading</div>}>
      <Row label="Failed to load" hint={props.error}>
        <Button size="sm" variant="outline" onClick={props.retry}>Try again</Button>
      </Row>
    </Show>
  );
}

export const PAGE_SIZE = 8;

// One page of `items` at a time. The page stays in range as items are
// removed, so deleting the last entry of the last page shows the one before.
export function usePaging<T>(items: () => T[], size = PAGE_SIZE) {
  const [page, setPage] = createSignal(0);
  const pages = () => Math.max(1, Math.ceil(items().length / size));
  const current = () => Math.min(page(), pages() - 1);
  const shown = () => items().slice(current() * size, (current() + 1) * size);
  const pager = (label: string) => (
    <Show when={pages() > 1}>
      <Pager label={label} page={current()} pages={pages()} size={size} total={items().length} onPage={setPage} />
    </Show>
  );
  return { shown, pager, setPage };
}

export function Pager(props: { label: string; page: number; pages: number; size: number; total: number; onPage: (page: number) => void }) {
  const first = () => props.page * props.size + 1;
  const last = () => Math.min(props.total, (props.page + 1) * props.size);
  return (
    <nav class="pager" aria-label={`${props.label} pages`}>
      <span class="pager-range" aria-live="polite">{first()}–{last()} of {props.total}</span>
      <IconButton size="sm" label="Previous page" disabled={props.page === 0} onClick={() => props.onPage(props.page - 1)}><ChevronLeft size={16} aria-hidden="true" /></IconButton>
      <IconButton size="sm" label="Next page" disabled={props.page >= props.pages - 1} onClick={() => props.onPage(props.page + 1)}><ChevronRight size={16} aria-hidden="true" /></IconButton>
    </nav>
  );
}

// A section's list: the load state while `items` is null, the `empty` line
// when it has none, otherwise one page of entries. `focus` turns to the page
// holding that item once, when it first appears; later reloads leave the
// page the person chose.
export function SettingsList<T>(props: { items: T[] | null | undefined; error: string | null; retry: () => void; empty: string; label: string; focus?: T | undefined; children: (item: T) => JSX.Element }) {
  const paging = usePaging(() => props.items || []);
  let focused = false;
  createEffect(() => {
    const at = props.focus === undefined ? -1 : (props.items || []).indexOf(props.focus);
    if (focused || at < 0) return;
    focused = true;
    paging.setPage(Math.floor(at / PAGE_SIZE));
  });
  return (
    <Show when={props.items} fallback={<LoadState error={props.error} retry={props.retry} />}>
      <For each={paging.shown()} fallback={<EmptyState size="line" title={props.empty} />}>{(item) => props.children(item)}</For>
      {paging.pager(props.label)}
    </Show>
  );
}

// A yes/no setting on its own line, as a switch.
export function SwitchRow(props: { id?: string; label: string; hint?: string | null | undefined; checked: boolean; disabled?: boolean; title?: string | undefined; onChange: (on: boolean) => void }) {
  const id = props.id ?? createUniqueId();
  return (
    <Row label={props.label} hint={props.hint} for={id}>
      <span class="switch-cell" title={props.title}>
        <Toggle checked={props.checked} {...(props.disabled !== undefined && { disabled: props.disabled })} onChange={props.onChange}>
          <SwitchControl size="sm" inputId={id} label={props.label}><SwitchThumb /></SwitchControl>
        </Toggle>
      </span>
    </Row>
  );
}

// Asks before removing `item`, runs `remove`, and takes the item out of the
// list once that worked. Resolves true when it was removed.
export async function removeItem<T extends { id: string }>(
  item: T,
  setList: (update: (list: T[] | null) => T[]) => unknown,
  ask: { title: string; body?: string | undefined; action: string },
  remove: () => Promise<unknown>,
  // Run once removed, also when a "Try again" removes it later.
  after?: () => void
): Promise<boolean> {
  if (!(await confirm(ask.title, { body: ask.body, action: ask.action, danger: true }))) return false;
  return attempt(async () => {
    await remove();
    setList((list) => (list || []).filter((x) => x.id !== item.id));
    after?.();
  });
}
