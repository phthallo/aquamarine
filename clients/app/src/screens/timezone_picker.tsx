import { createMemo, createSignal, For, Show } from "solid-js";
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover";
import { timezoneOptions } from "../preference_fields.js";
import { etcZoneLabel } from "../zone";

// "GMT+10", "GMT-3:30" or "GMT" for a zone right now.
function offsetOf(zone: string) {
  try {
    const part = new Intl.DateTimeFormat("en", { timeZone: zone, timeZoneName: "shortOffset" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName");
    return part?.value || "";
  } catch {
    return "";
  }
}

const fold = (s: string) => s.toLowerCase().replace(/[_/\s]+/g, " ").trim();

// Chromium and Node list some zones by their old IANA names.
const RENAMED: Record<string, string> = {
  "Asia/Calcutta": "Kolkata",
  "Asia/Saigon": "Ho Chi Minh",
  "Asia/Rangoon": "Yangon",
  "Asia/Katmandu": "Kathmandu",
  "Europe/Kiev": "Kyiv",
  "America/Godthab": "Nuuk",
  "Pacific/Truk": "Chuuk",
  "Pacific/Ponape": "Pohnpei",
  "Pacific/Enderbury": "Kanton",
  "Atlantic/Faeroe": "Faroe",
};

// A timezone chosen by typing part of its name or offset, such as "sydney",
// "new york" or "gmt+10".
export function TimezonePicker(props: { value: string; onChange: (zone: string) => void; label: string; title?: string; class?: string; id?: string | undefined }) {
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [active, setActive] = createSignal(0);
  const zones = createMemo(() => timezoneOptions(props.value).map(([value, name]: [string, string]) => {
    const offset = offsetOf(value);
    const label = etcZoneLabel(value) ?? name;
    return { value, label, offset, text: fold(`${label} ${name} ${RENAMED[value] || ""} ${offset}`) };
  }));
  const shown = createMemo(() => {
    const words = fold(query()).split(" ").filter(Boolean);
    return words.length ? zones().filter((z) => words.every((w) => z.text.includes(w))) : zones();
  });
  let list: HTMLUListElement | undefined;
  const listId = `tz-list-${Math.random().toString(36).slice(2, 8)}`;

  function show(next: boolean) {
    setOpen(next);
    if (!next) return;
    setQuery("");
    const at = zones().findIndex((z) => z.value === props.value);
    setActive(Math.max(0, at));
    queueMicrotask(() => scrollTo(active()));
  }
  function scrollTo(i: number) {
    list?.querySelector(`[data-index="${i}"]`)?.scrollIntoView?.({ block: "nearest" });
  }
  function move(by: number) {
    const n = shown().length;
    if (!n) return;
    const next = Math.min(n - 1, Math.max(0, active() + by));
    setActive(next);
    scrollTo(next);
  }
  function choose(zone: string) {
    props.onChange(zone);
    setOpen(false);
  }
  function keydown(e: KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "PageDown") { e.preventDefault(); move(10); }
    else if (e.key === "PageUp") { e.preventDefault(); move(-10); }
    else if (e.key === "Enter") {
      e.preventDefault();
      const zone = shown()[active()];
      if (zone) choose(zone.value);
    }
  }
  const current = () => zones().find((z) => z.value === props.value);

  return (
    <Popover open={open()} onOpenChange={show} placement="bottom-start">
      <PopoverTrigger as="button" type="button" id={props.id} class={`tz-trigger ${props.class || ""}`} aria-label={props.label} title={props.title || props.label}>
        <span class="name">{current()?.label || etcZoneLabel(props.value) || props.value}</span>
      </PopoverTrigger>
      <PopoverContent class="tz-picker" trapFocus>
        <input
          type="search"
          enterkeyhint="search"
          class="tz-search"
          role="combobox"
          aria-label={`Search ${props.label.toLowerCase()}`}
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={shown()[active()] ? `${listId}-${active()}` : undefined}
          placeholder="Search city or offset"
          autofocus
          value={query()}
          onInput={(e) => { setQuery(e.currentTarget.value); setActive(0); if (list) list.scrollTop = 0; }}
          onKeyDown={keydown}
        />
        <ul class="tz-list" role="listbox" id={listId} aria-label={props.label} ref={list}>
          <For each={shown()}>{(z, i) => (
            <li
              role="option"
              id={`${listId}-${i()}`}
              data-index={i()}
              aria-selected={z.value === props.value}
              classList={{ active: i() === active() }}
              onPointerMove={() => setActive(i())}
              onClick={() => choose(z.value)}
            >
              <span class="name">{z.label}</span>
              <span class="offset">{z.offset}</span>
            </li>
          )}</For>
        </ul>
        <Show when={!shown().length}><p class="tz-empty">No matching timezone</p></Show>
      </PopoverContent>
    </Popover>
  );
}
