import { createMemo, createSignal } from "solid-js";
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover";
import { SearchList } from "~/ui/search-list";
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
  const zones = createMemo(() => timezoneOptions(props.value).map(([value, name]: [string, string]) => {
    const hint = offsetOf(value);
    const label = etcZoneLabel(value) ?? name;
    return { value, label, hint, text: `${label} ${name} ${RENAMED[value] || ""} ${hint}` };
  }));
  const current = () => zones().find((z) => z.value === props.value);

  return (
    <Popover open={open()} onOpenChange={setOpen} placement="bottom-start">
      <PopoverTrigger as="button" type="button" id={props.id} class={`tz-trigger ${props.class || ""}`} aria-label={props.label} title={props.title || props.label}>
        <span class="name">{current()?.label || etcZoneLabel(props.value) || props.value}</span>
      </PopoverTrigger>
      <PopoverContent class="tz-picker" trapFocus>
        <SearchList open={open()} label={props.label} placeholder="Search city or offset" empty="No matching timezone" options={zones()} value={props.value} onChoose={(zone) => { props.onChange(zone); setOpen(false); }} />
      </PopoverContent>
    </Popover>
  );
}
