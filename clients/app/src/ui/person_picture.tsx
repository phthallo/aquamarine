import { For, Show, createEffect, createMemo, on, onMount, type JSX } from "solid-js";
import { X } from "lucide-solid";
import { IconButton } from "./icon-button";
import "../styles/later/gate.css";
import "../styles/onboarding.css";

// The person as setup knows them so far, beside the setup steps: their name
// and workspace, projects (on a month ruler when an end month is known), a
// week with their usual hours and weekly things, the people they deal with,
// and the lines of their memory note. It draws only what it is given.
// An item that arrives after the picture is drawn lands with an outline that
// fades; an item already in `seen` never does again, so going back to a step
// or reopening setup does not replay it.

export interface PictureProject { name: string; ends?: string | null; remove?: () => void }
export interface PictureWeekly { label: string; days: string[]; start?: string | undefined; end?: string | undefined }
export interface PicturePerson { name: string; role?: string | undefined; remove?: () => void }
export interface PictureLine { text: string; remove?: () => void }

export interface PersonPictureProps {
  name: string;
  workspace: string;
  hours?: { start: string; end: string; days: string[] } | null;
  projects?: PictureProject[];
  weekly?: PictureWeekly[];
  people?: PicturePerson[];
  lines?: PictureLine[];
  seen?: Set<string>;
  // While true, new items are drawn without the landing outline.
  quiet?: () => boolean;
}

const WEEK = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const MAX_MONTHS = 12;
// The tag palette (TAG_COLORS) without gray, which the usual hours use.
const WEEKLY_COLOURS = ["blue", "teal", "green", "amber", "rose", "violet"];

const minutes = (hm: string | undefined) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm || "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

const monthIndex = (ym: string) => {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : null;
};

const initial = (name: string) => [...name.trim()][0]?.toUpperCase() ?? "";

export function PersonPicture(props: PersonPictureProps) {
  const seen = props.seen ?? new Set<string>();
  let drawn = false;
  onMount(() => { drawn = true; });
  // Called once as each item's element is made.
  const landed = (key: string) => {
    const fresh = drawn && !props.quiet?.() && !seen.has(key);
    seen.add(key);
    return fresh;
  };

  const now = new Date();
  const thisMonth = now.getFullYear() * 12 + now.getMonth();
  const monthName = new Intl.DateTimeFormat(undefined, { month: "short" });
  const dayName = new Intl.DateTimeFormat(undefined, { weekday: "narrow" });
  // 2026-12-14 was a Monday.
  const dayLabels = WEEK.map((_, i) => dayName.format(new Date(2026, 11, 14 + i)));

  const projects = () => props.projects ?? [];
  // The month each project ends in, counted from this month; none when
  // unknown or past.
  const span = (p: PictureProject) => {
    const end = p.ends ? monthIndex(p.ends) : null;
    return end != null && end >= thisMonth ? end - thisMonth : null;
  };
  const dated = () => projects().filter((p) => span(p) != null);
  const undated = () => projects().filter((p) => span(p) == null);
  const months = () => Math.min(MAX_MONTHS, Math.max(3, ...dated().map((p) => span(p)! + 1)));
  const byName = createMemo(() => new Map(projects().map((p) => [p.name, p])));
  const removable = () => dated().some((p) => p.remove);
  const removeButton = (name: string, style?: JSX.CSSProperties) => (
    <Show when={byName().get(name)?.remove}>{(remove) => (
      <IconButton size="sm" label={`Remove ${name}`} style={style} onClick={() => remove()()}><X size={16} aria-hidden="true" /></IconButton>
    )}</Show>
  );

  // The day from 06:00 to 20:00, stretched to fit the hours and weekly things.
  const range = createMemo(() => {
    const times = [props.hours?.start, props.hours?.end, ...(props.weekly ?? []).flatMap((w) => [w.start, w.end])].map(minutes).filter((m): m is number => m != null);
    return { from: Math.min(360, ...times), to: Math.max(1200, ...times) };
  });
  const place = (start: string | undefined, end: string | undefined) => {
    const { from, to } = range();
    const a = minutes(start), b = minutes(end);
    const top = a ?? minutes(props.hours?.start) ?? from;
    const bottom = b != null && b > top ? b : top + 45;
    return { top: `${((top - from) / (to - from)) * 100}%`, height: `${(Math.min(bottom, to) - top) / (to - from) * 100}%` };
  };
  const weekly = () => props.weekly ?? [];
  // Each weekly thing its own tag colour, in the order they came; one with
  // no start time is an all-day chip above the day.
  const weeklyKey = (w: PictureWeekly) => `${w.label}|${w.start ?? ""}|${w.end ?? ""}`;
  const colourOf = (key: string) => `c-${WEEKLY_COLOURS[Math.max(0, weekly().map(weeklyKey).indexOf(key)) % WEEKLY_COLOURS.length]}`;
  const lines = () => props.lines ?? [];
  // The list scrolls when the picture is capped; a line added shows.
  let memory: HTMLDivElement | undefined;
  createEffect(on(() => lines().length, (count, before) => {
    if (memory && before != null && count > before) memory.scrollTop = memory.scrollHeight;
  }));

  return (
    <div class="person-picture">
      <div class="pp-me" classList={{ ghost: !props.name.trim() }}>
        <Show when={!!props.name.trim()} fallback={<b aria-hidden="true" />}>
          <b aria-hidden="true" classList={{ "pp-fresh": landed("me") }}>{initial(props.name)}</b>
        </Show>
        <span>{props.name.trim()}<small>{props.workspace}</small></span>
      </div>

      <Show when={projects().length}>
        <Show when={dated().length}>
          <div class="pp-ruler" style={{ "grid-template-columns": `repeat(${months()}, minmax(0, 1fr))${removable() ? " auto" : ""}` }}>
            <For each={Array.from({ length: months() }, (_, i) => i)}>{(i) => (
              <span class="pp-month" aria-hidden="true">{monthName.format(new Date(now.getFullYear(), now.getMonth() + i, 1))}</span>
            )}</For>
            <For each={dated().map((p) => p.name)}>{(name, i) => (
              <>
                <div class="pp-bar pp-end" classList={{ "pp-fresh": landed(`project:${name}`), alt: i() % 2 === 1 }}
                  style={{ "grid-row": i() + 2, "grid-column": `1 / ${Math.min(span(byName().get(name)!) ?? 0, months() - 1) + 2}` }}>{name}</div>
                {removeButton(name, { "grid-row": i() + 2, "grid-column": months() + 1 })}
              </>
            )}</For>
          </div>
        </Show>
        <Show when={undated().length}>
          <div class="pp-chips">
            <For each={undated().map((p) => p.name)}>{(name, i) => (
              <div class="pp-project">
                <div class="pp-bar" classList={{ "pp-fresh": landed(`project:${name}`), alt: i() % 2 === 1 }}>{name}</div>
                {removeButton(name)}
              </div>
            )}</For>
          </div>
        </Show>
      </Show>

      <div>
        <div class="pp-week" aria-hidden="true">
          <For each={dayLabels}>{(d) => <span class="pp-day">{d}</span>}</For>
          <Show when={weekly().some((w) => !w.start)}>
            <For each={WEEK}>{(day) => (
              <div class="pp-allday">
                <For each={weekly().filter((w) => !w.start && w.days.includes(day)).map(weeklyKey)}>{(key) => (
                  <i class={colourOf(key)} classList={{ "pp-fresh": landed(`weekly:${day}:${key}`) }} />
                )}</For>
              </div>
            )}</For>
          </Show>
          <For each={WEEK}>{(day) => (
            <div class="pp-col">
              <Show when={props.hours && props.hours.days.includes(day) ? `${props.hours.start}-${props.hours.end}` : null} keyed>{(key) => (
                <i class="pp-band" classList={{ "pp-fresh": landed(`band:${day}:${key}`) }} style={place(props.hours!.start, props.hours!.end)} />
              )}</Show>
              <For each={weekly().filter((w) => w.start && w.days.includes(day)).map(weeklyKey)}>{(key) => {
                const [, start, end] = key.split("|");
                return <i class={`pp-block ${colourOf(key)}`} classList={{ "pp-fresh": landed(`weekly:${day}:${key}`) }} style={place(start || undefined, end || undefined)} />;
              }}</For>
            </div>
          )}</For>
        </div>
        <div class="pp-legend">
          <For each={weekly().map(weeklyKey)}>{(key) => <span class={colourOf(key)}>{key.split("|")[0]}</span>}</For>
        </div>
      </div>

      <div class="pp-people">
        <For each={(props.people ?? []).map((p) => p.name)}>{(name) => {
          const person = () => props.people?.find((p) => p.name === name);
          return (
            <div class="pp-who" classList={{ "pp-fresh": landed(`person:${name}`) }}>
              <b aria-hidden="true">{initial(name)}</b>
              <span>{name}<Show when={person()?.role}><small>{person()?.role}</small></Show></span>
              <Show when={person()?.remove}>{(remove) => (
                <IconButton size="sm" label={`Remove ${name}`} onClick={() => remove()()}><X size={16} aria-hidden="true" /></IconButton>
              )}</Show>
            </div>
          );
        }}</For>
      </div>

      <Show when={lines().length}>
        <div class="pp-memory" ref={memory}>
          <For each={lines().map((l) => l.text)}>{(text) => {
            const line = () => lines().find((l) => l.text === text);
            return (
              <div classList={{ "pp-fresh": landed(`line:${text}`) }}>
                <span>{text}</span>
                <Show when={line()?.remove}>
                  <IconButton size="sm" label={`Remove ${text}`} onClick={() => line()?.remove?.()}><X size={16} aria-hidden="true" /></IconButton>
                </Show>
              </div>
            );
          }}</For>
        </div>
      </Show>
    </div>
  );
}
