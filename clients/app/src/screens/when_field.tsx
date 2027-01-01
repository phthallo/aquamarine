// When an event starts and ends: one date, a start time and an end time.
// The end date shows only when it differs from the start date or the event
// lasts all day. Values are datetime-local strings ("2026-12-10T09:45") on
// the event's wall clock.
import { createEffect, createSignal, Show, type JSX } from "solid-js";
import { addDays } from "../calendar";
import { fmtDate, fmtFullDate, workspaceToday } from "../format";
import { X } from "lucide-solid";

const two = (n: number) => String(n).padStart(2, "0");

// "9", "945", "9:45", "9.45am", "5 pm" or "17:45" as "HH:MM", or null.
export function parseClock(text: string): string | null {
  const m = /^(\d{1,2})(?:[:.]?(\d{2}))?\s*([ap])?\.?m?\.?$/i.exec(text.trim());
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] || 0);
  const half = m[3]?.toLowerCase();
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === "p" ? 12 : 0);
  }
  return hour > 23 || minute > 59 ? null : `${two(hour)}:${two(minute)}`;
}

export function fmtClockTime(hhmm: string, timeFormat?: string) {
  const [hour, minute] = hhmm.split(":").map(Number);
  if (Number.isNaN(hour) || Number.isNaN(minute)) return "";
  return timeFormat === "12h" ? `${hour % 12 || 12}:${two(minute)} ${hour < 12 ? "am" : "pm"}` : `${two(hour)}:${two(minute)}`;
}

const minutesOf = (value: string) => {
  const [y, m, d] = value.slice(0, 10).split("-").map(Number);
  const [hour, minute] = value.slice(11).split(":").map(Number);
  return Date.UTC(y, m - 1, d, hour || 0, minute || 0) / 60000;
};
const shifted = (value: string, minutes: number) => new Date((minutesOf(value) + minutes) * 60000).toISOString().slice(0, 16);

// The browser's date input, which has no value while a date is typed only in
// part, and years such as 0002 on the way to 2026. Deleting a date by keyboard
// sends one input event, while the rest of it still stands. So an empty field
// clears an optional date, and restores any other, once the person leaves it
// or presses Enter or Escape. A year typed as 27 is read as 2027 then; one
// under 21 may be the start of a year, so it restores the date.
export function DateInput(props: { id: string; label?: string; value: string; onPick: (day: string) => void; onClear?: (() => void) | undefined; onClick?: ((e: { currentTarget: HTMLInputElement }) => void) | undefined; onBlur?: () => void }) {
  const picked = (el: HTMLInputElement) => el.value >= "1000";
  const settle = (el: HTMLInputElement) => {
    if (picked(el)) return;
    if (el.value >= "0021" && el.value < "0100") {
      el.value = `20${el.value.slice(2)}`;
      props.onPick(el.value);
    } else if (!el.value && !el.validity.badInput && props.onClear) { if (props.value) props.onClear(); }
    else el.value = props.value;
  };
  return (
    <input
      id={props.id}
      type="date"
      aria-label={props.label}
      value={props.value}
      onInput={(e) => {
        const el = e.currentTarget;
        if (picked(el)) props.onPick(el.value);
        else if (!el.value && !el.validity.badInput) props.onClear?.();
      }}
      onClick={(e) => props.onClick?.(e)}
      // Before the handlers of the form or dialog around it, which save or
      // ask whether to discard.
      on:keydown={(e) => { if (e.key === "Enter" || e.key === "Escape") settle(e.currentTarget); }}
      onBlur={(e) => { props.onBlur?.(); settle(e.currentTarget); }}
    />
  );
}

// A date as text, with the browser's date picker behind it: a click or a
// key on it opens the picker.
// With `onClear` the date is optional: it reads `empty` while blank and has
// a button that clears it, after `children` (a time that goes with the date).
export function DateButton(props: { id: string; label: string; value: string; onPick: (day: string) => void; empty?: string; onClear?: () => void; children?: JSX.Element }) {
  const text = () => {
    if (!props.value) return props.empty || "Date";
    const [y, m, d] = props.value.split("-").map(Number);
    // The year only when it is not this one, so a date and time fit one line in the task dialog.
    const date = new Date(y, m - 1, d);
    return y === Number(workspaceToday().slice(0, 4)) ? fmtDate(date) : fmtFullDate(date);
  };
  const [typing, setTyping] = createSignal(false);
  return (
    <>
    <span class="when-date" classList={{ typing: typing(), blank: !props.value }}>
      <span aria-hidden="true">{text()}</span>
      <DateInput
        id={props.id}
        label={props.label}
        value={props.value}
        onPick={props.onPick}
        onClear={props.onClear}
        onClick={(e) => {
          // Where the picker cannot open, the input shows so the date can be typed.
          try { e.currentTarget.showPicker(); } catch { setTyping(true); }
        }}
        onBlur={() => setTyping(false)}
      />
    </span>
    {props.children}
    <Show when={props.onClear && props.value}>
      <button type="button" class="when-clear" aria-label={`Clear ${props.label.toLowerCase()}`} title="Clear" onClick={() => props.onClear!()}><X aria-hidden="true" /></button>
    </Show>
    </>
  );
}

// A time typed as text. What is typed applies as soon as it reads as a time;
// the field is rewritten in the workspace's format once it loses focus.
// `bare` says the text named no am or pm.
export function TimeInput(props: { id: string; label: string; value: string; timeFormat?: string | undefined; onPick: (hhmm: string, bare: boolean) => void; onFocus?: () => void }) {
  let el!: HTMLInputElement;
  const shown = () => fmtClockTime(props.value, props.timeFormat);
  createEffect(() => { const text = shown(); if (document.activeElement !== el) el.value = text; });
  return (
    <input
      ref={el}
      id={props.id}
      class="when-time"
      type="text"
      autocomplete="off"
      spellcheck={false}
      aria-label={props.label}
      onInput={(e) => { const text = e.currentTarget.value; const time = parseClock(text); if (time) props.onPick(time, !/[ap]/i.test(text)); }}
      onBlur={() => { el.value = shown(); }}
      onFocus={() => { props.onFocus?.(); el.select(); }}
    />
  );
}

export function WhenRange(props: {
  starts: string;
  ends: string;
  allDay: boolean;
  timeFormat?: string | undefined;
  onStarts: (value: string) => void;
  onEnds: (value: string) => void;
}) {
  const startDay = () => props.starts.slice(0, 10);
  const endDay = () => props.ends.slice(0, 10);
  const startTime = () => props.starts.slice(11) || "09:00";
  const endTime = () => props.ends.slice(11) || "10:00";
  // Moving the start keeps the event's length.
  function moveStart(value: string) {
    const length = props.starts && props.ends ? minutesOf(props.ends) - minutesOf(props.starts) : 60;
    props.onStarts(value);
    props.onEnds(shifted(value, Math.max(length, 0)));
  }
  // An end time at or before the start means the next day. The day the end
  // was on when typing began decides, so "1" on the way to "17:45" does not
  // leave the end a day late.
  let endWas = endDay();
  function pickEndTime(typed: string, bare: boolean) {
    const oneDay = endWas <= startDay();
    // On a 12-hour clock "5" after a 9:45 am start means 5 pm.
    let time = typed;
    const hour = Number(typed.slice(0, 2));
    if (bare && oneDay && props.timeFormat === "12h" && hour >= 1 && hour <= 11 && typed <= startTime()) {
      const later = `${two(hour + 12)}${typed.slice(2)}`;
      if (later > startTime()) time = later;
    }
    const day = !oneDay ? endWas : time <= startTime() ? addDays(startDay(), 1) : startDay();
    props.onEnds(`${day}T${time}`);
  }
  return (
    <span class="range when-range">
      <DateButton id="event-start-date" label="Start date" value={startDay()} onPick={(day) => moveStart(`${day}T${startTime()}`)} />
      <Show when={!props.allDay} fallback={<span class="muted" aria-hidden="true">–</span>}>
        <span class="when-times">
          <TimeInput id="event-start-time" label="Start time" value={startTime()} timeFormat={props.timeFormat} onPick={(time) => moveStart(`${startDay()}T${time}`)} />
          <span class="muted" aria-hidden="true">–</span>
          <TimeInput id="event-end-time" label="End time" value={endTime()} timeFormat={props.timeFormat} onPick={pickEndTime} onFocus={() => { endWas = endDay(); }} />
        </span>
      </Show>
      <Show when={props.allDay || endDay() !== startDay()}>
        <DateButton id="event-end-date" label="End date" value={endDay()} onPick={(day) => props.onEnds(`${day}T${endTime()}`)} />
      </Show>
    </span>
  );
}
