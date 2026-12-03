import { createSignal, Show } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import { fmtTime } from "../format";
import { clocksDiffer, validTimezone, zoneCity } from "../zone";
import { Button } from "../ui/button";

const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const keptKey = (workspace: string, device: string) => `zone-kept:${workspace}|${device}`;

// Today follows the workspace's timezone. When this device's clock reads
// differently, say so once per pair of zones.
export function ZoneNotice(props: { store: Store }) {
  const store = useStore(props.store);
  const workspace = () => validTimezone(store().pref("timezone"));
  const device = () => validTimezone(deviceZone());
  const [kept, setKept] = createSignal(false);
  const shown = () => {
    const w = workspace(), d = device();
    if (!w || !d || kept() || !clocksDiffer(new Date(), w, d)) return null;
    try { if (localStorage.getItem(keptKey(w, d))) return null; } catch { /* storage unavailable */ }
    return { w, d };
  };
  const keep = (w: string, d: string) => {
    try { localStorage.setItem(keptKey(w, d), "1"); } catch { /* storage unavailable */ }
    setKept(true);
  };
  // Today is fetched for the workspace's date, so fetch it again once the
  // new zone is saved.
  const use = async (d: string) => {
    await props.store.updatePreferences({ timezone: d });
    await props.store.flush();
    await props.store.refresh();
  };
  return (
    <Show when={shown()}>{(z) => (
      <div class="zone-notice" role="status">
        <span>
          Today uses the workspace's {zoneCity(z().w)} time ({fmtTime(new Date().toISOString(), store().timeFormat, z().w)}).
          This device is on {zoneCity(z().d)} time.
        </span>
        <span class="tl-actions">
          <Show when={store().manager}>
            <Button variant="outline" size="sm" onClick={() => void use(z().d)}>Use {zoneCity(z().d)}</Button>
          </Show>
          <Button variant="ghost" size="sm" onClick={() => keep(z().w, z().d)}>Keep {zoneCity(z().w)}</Button>
        </span>
      </div>
    )}</Show>
  );
}
