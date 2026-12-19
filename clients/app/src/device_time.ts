// "\n\nNow is Sunday 15 November 2026, 13:40.", as `agent::now_line`: the
// line that ends the first message of a run this device drives. Apart from
// device_loop.ts, which loads only when such a run starts.
export function nowLine(timeZone: string | undefined, at = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(at).map((p) => [p.type, p.value]));
  return `\n\nNow is ${parts.weekday} ${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute}.`;
}
