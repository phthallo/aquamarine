import { createSignal, Show } from "solid-js";
import { Search } from "lucide-solid";
import { Button } from "~/ui/button";
import { PaletteList, comboboxProps, paletteSearch, type SearchProps } from "./palette";
import { keepSelection, returnTo, spotOf, type Spot } from "../focus_return";
import { SEARCH, keyLabel, keysOf } from "../shortcuts";

export interface HeadSearchHandle {
  focus(): void;
  input(): HTMLInputElement | undefined;
  // Empties the field and closes its results, keeping focus where it is.
  clear(): void;
}

// The search field in the header row. On the desktop its results drop
// under it while it has focus; on a phone the top bar turns into the field,
// with Cancel, and the results fill the screen under it.
export function HeadSearch(props: SearchProps & { phone?: boolean; onCancel?: () => void; onFocus?: () => void; register?: (handle: HeadSearchHandle) => void }) {
  let input: HTMLInputElement | undefined;
  const [open, setOpen] = createSignal(!!props.phone);
  const search = paletteSearch({
    store: props.store,
    nav: props.nav,
    commands: () => props.commands(),
    ask: props.ask,
    onClose: (picked) => {
      search.type("");
      if (!props.phone) {
        setOpen(false);
        input?.blur();
      }
      props.onClose(picked);
    }
  });
  // The field stays mounted, so each opening starts from the first row, as a
  // freshly opened list would.
  const show = () => {
    if (open()) return;
    search.type(search.query());
    setOpen(true);
  };
  // Read before the field takes focus, which moves the caret.
  let reselect: ReturnType<typeof keepSelection> | undefined;
  const keepCaret = () => { if (document.activeElement !== input) reselect = keepSelection(); };
  props.register?.({
    focus: () => { keepCaret(); input?.focus(); show(); },
    input: () => input,
    clear: () => { search.type(""); if (!props.phone) setOpen(false); }
  });
  // What had focus before the field, which Escape gives it back to.
  let opener: Spot | null = null;
  // The window lost focus while the field had it, so the field gets focus
  // back from nothing.
  let away = false;
  const focused = (e: FocusEvent & { currentTarget: HTMLElement }) => {
    const from = e.relatedTarget as HTMLElement | null;
    if (!away && !e.currentTarget.closest(".head-search")?.contains(from)) opener = from && spotOf(from);
    away = false;
    show();
    props.onFocus?.();
  };
  const close = () => {
    const back = opener, select = reselect;
    reselect = undefined;
    if (props.phone) props.onCancel?.();
    else {
      setOpen(false);
      input?.blur();
    }
    if (!back) return;
    if (back.el.isConnected) (back.el as HTMLElement).focus({ preventScroll: true });
    if (document.activeElement === back.el) select?.(back.el);
    else returnTo(back);
  };
  function keydown(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== "Tab") show();
    if (open()) search.keydown(e);
  }
  return (
    <div class="head-search" classList={{ phone: !!props.phone, open: open() }} onPointerDown={keepCaret}
      onFocusOut={(e) => {
        away = document.activeElement === input;
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        if (!away) reselect = undefined;
        if (!props.phone) setOpen(false);
      }}>
      {/* A press beside the input would drop focus to the page before the input gets it. */}
      <label class="head-field" onMouseDown={(e) => { if (e.target !== input) e.preventDefault(); }}>
        <Search size={props.phone ? 16 : 14} aria-hidden="true" />
        <input
          type="search"
          enterkeyhint="search"
          placeholder={props.phone ? "Search" : "Search or run a command"}
          aria-label="Search or run a command"
          {...comboboxProps(search, open)}
          value={search.query()}
          onInput={(e) => { setOpen(true); search.type(e.currentTarget.value); }}
          onKeyDown={keydown}
          onFocus={focused}
          ref={(el) => { input = el; if (props.phone) queueMicrotask(() => el.focus()); }}
        />
        <Show when={!props.phone && !open() && keysOf(SEARCH)}>{(keys) => <kbd aria-hidden="true">{keyLabel(keys())}</kbd>}</Show>
      </label>
      <Show when={props.phone}>
        <Button variant="ghost" class="head-cancel" onClick={() => props.onCancel?.()}>Cancel</Button>
      </Show>
      <Show when={open()}>
        {/* A press on a row keeps focus in the field, so the click lands before blur closes the list. */}
        <div class="palette head-results" onMouseDown={(e) => e.preventDefault()}>
          <PaletteList search={search} />
        </div>
      </Show>
    </div>
  );
}
