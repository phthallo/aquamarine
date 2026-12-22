import { Match, onCleanup, onMount, Switch } from "solid-js";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import { deviceAlerts, setAlerts } from "../../push_state";
import { inTauri } from "../../platform";
import { browserName } from "./devices";
import { Row, SwitchRow } from "./row";

// iPhone and iPad browsers have notifications only for an app on the Home
// Screen. An iPad reports itself as a Mac, but one with a touch screen.
function appleDevice(): "iPhone" | "iPad" | null {
  if (inTauri() || (navigator as { standalone?: boolean }).standalone) return null;
  const agent = navigator.userAgent;
  if (/iPhone|iPod/.test(agent)) return "iPhone";
  return /iPad/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1) ? "iPad" : null;
}

export function DeviceNotifications(props: { store: Store }) {
  const store = useStore(props.store);
  const state = () => deviceAlerts(store());
  const browser = browserName(navigator.userAgent);
  const app = browser.split(" on ")[0];
  onMount(() => {
    // The person can also change the permission in the browser's own settings.
    let status: PermissionStatus | undefined;
    const changed = () => props.store.changed();
    void navigator.permissions?.query({ name: "notifications" }).then((s) => { status = s; s.addEventListener("change", changed); }).catch(() => {});
    onCleanup(() => status?.removeEventListener("change", changed));
  });
  return (
    <Switch>
      <Match when={state() === "unsupported" && appleDevice()}>{(device) => (
        <>
          <Row label={`On this ${device()}`} hint="Add Aquamarine to the Home Screen first" />
          <ol class="steps">
            <li>Tap Share in Safari</li>
            <li>Tap Add to Home Screen</li>
            <li>Open Aquamarine from there</li>
          </ol>
        </>
      )}</Match>
      <Match when={state() !== "unsupported"}>
        <SwitchRow label="On this device" checked={state() === "on"} disabled={state() === "blocked"}
          hint={inTauri() ? (state() === "blocked" ? "Blocked in Android's settings" : null) : state() === "blocked" ? `Blocked in ${app === "Browser" ? "the browser" : app}'s site permissions` : browser}
          onChange={(on) => void setAlerts(props.store, on)} />
      </Match>
    </Switch>
  );
}
