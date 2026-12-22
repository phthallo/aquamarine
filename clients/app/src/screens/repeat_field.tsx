import { For, Show } from "solid-js";
import { Chip } from "~/ui/chip";
import { Field } from "./shared_fields";
import { fmtDay } from "../format";
import { shiftDay, weekdayOf, type Freq, type Rule } from "../recurrence";

const FREQS: [Freq, string, string][] = [["DAILY", "Daily", "day"], ["WEEKLY", "Weekly", "week"], ["MONTHLY", "Monthly", "month"], ["YEARLY", "Yearly", "year"]];
const DAYS = [["M", "Monday"], ["T", "Tuesday"], ["W", "Wednesday"], ["T", "Thursday"], ["F", "Friday"], ["S", "Saturday"], ["S", "Sunday"]];

// A rule in the field's words, for the middle of a phrase: "every 2 weeks
// on Mon, Wed until 18 Dec".
export function repeatText(rule: Rule, today: string) {
  const [, name, unit] = FREQS.find(([f]) => f === rule.freq)!;
  const often = rule.interval > 1 ? `every ${rule.interval} ${unit}s` : name.toLowerCase();
  const on = rule.freq === "WEEKLY" && rule.days.length ? ` on ${rule.days.map((d) => DAYS[d][1].slice(0, 3)).join(", ")}` : "";
  const ends = rule.until ? ` until ${fmtDay(rule.until, today)}` : rule.count ? `, ${rule.count} ${rule.count === 1 ? "time" : "times"}` : "";
  return often + on + ends;
}

// How an event or task repeats: how often, on which weekdays for a weekly
// one, and when it ends. `start` is the day it starts on, which a weekly
// rule meets on unless other days are picked. A task's rule can't end
// after a count (`noCount`), and `label` names the frequency select.
export function RepeatField(props: { value: Rule | null; start: string; onChange: (rule: Rule | null) => void; id?: string; label?: string; noCount?: boolean }) {
  const id = props.id ?? "event-repeat";
  const rule = () => props.value;
  const set = (patch: Partial<Rule>) => props.onChange({ ...rule()!, ...patch });
  const pickFreq = (value: string) => {
    if (!value) return props.onChange(null);
    const freq = value as Freq;
    const days = freq === "WEEKLY" ? (rule()?.days.length ? rule()!.days : [weekdayOf(props.start)]) : [];
    props.onChange({ interval: 1, ...rule(), freq, days });
  };
  // A weekly rule keeps at least one day.
  const toggleDay = (day: number) => {
    const days = rule()!.days.length ? rule()!.days : [weekdayOf(props.start)];
    const next = days.includes(day) ? days.filter((d) => d !== day) : [...days, day].sort((a, b) => a - b);
    if (next.length) set({ days: next });
  };
  const ends = () => (rule()?.until ? "until" : rule()?.count ? "count" : "never");
  const pickEnds = (value: string) => {
    if (value === "until") set({ until: rule()!.until || shiftDay(props.start, 84), count: undefined });
    else if (value === "count") set({ count: rule()!.count || 10, until: undefined });
    else set({ until: undefined, count: undefined });
  };
  const whole = (text: string, max: number) => Math.min(max, Math.max(1, Math.round(Number(text)) || 1));
  const unit = () => FREQS.find(([f]) => f === rule()?.freq)?.[2] || "";

  return (
    <>
      <Field id={id} label={props.label ?? "Repeat"}>
        <select id={id} value={rule()?.freq || ""} onInput={(e) => pickFreq(e.currentTarget.value)}>
          <option value="">Does not repeat</option>
          <For each={FREQS}>{([value, name]) => <option value={value}>{name}</option>}</For>
        </select>
      </Field>
      <Show when={rule()}>{(r) => (
        <>
          <Field id={`${id}-interval`} label="Every" class="shown repeat-every">
            <input id={`${id}-interval`}type="number" inputMode="numeric" min="1" max="99" value={r().interval} onChange={(e) => set({ interval: whole(e.currentTarget.value, 99) })} />
            <span class="muted">{r().interval === 1 ? unit() : `${unit()}s`}</span>
          </Field>
          <Show when={r().freq === "WEEKLY"}>
            <span class="repeat-days" role="group" aria-label="Repeat on">
              <For each={DAYS}>{([letter, name], i) => (
                <Chip size="sm" pressed={(r().days.length ? r().days : [weekdayOf(props.start)]).includes(i())} title={name} aria-label={name} onClick={() => toggleDay(i())}>{letter}</Chip>
              )}</For>
            </span>
          </Show>
          <Field id={`${id}-ends`} label="Ends" class="shown">
            <select id={`${id}-ends`} value={ends()} onInput={(e) => pickEnds(e.currentTarget.value)}>
              <option value="never">Never</option>
              <option value="until">On a date</option>
              <Show when={!props.noCount}><option value="count">After</option></Show>
            </select>
          </Field>
          <Show when={r().until}>
            <Field id={`${id}-until`} label="Last day">
              <input id={`${id}-until`}type="date" value={r().until} min={props.start} onChange={(e) => { if (e.currentTarget.value) set({ until: e.currentTarget.value }); }} />
            </Field>
          </Show>
          <Show when={r().count}>
            <Field id={`${id}-count`} label="Times" class="repeat-every">
              <input id={`${id}-count`}type="number" inputMode="numeric" min="1" max="999" value={r().count} onChange={(e) => set({ count: whole(e.currentTarget.value, 999) })} />
              <span class="muted">{r().count === 1 ? "time" : "times"}</span>
            </Field>
          </Show>
        </>
      )}</Show>
    </>
  );
}
