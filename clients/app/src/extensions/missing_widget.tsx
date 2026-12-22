import { createEffect, createMemo, createSignal, Match, onCleanup, Show, Switch } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import { extensionSettingsRoute } from "../actions/extension";
import { Button } from "~/ui/button";
import { WidgetBody, WidgetEmpty } from "~/ui/widget";
import { ARRIVING_MS, hostFor } from "./hosts";

// What a pane says while its extension's widget is not there to draw. The
// pane stays, so turning the extension on brings the widget back.
export function MissingWidget(props: { store: Store; extensionId: string; go(path: string): void; close(): void }) {
  const store = useStore(props.store);
  const host = () => (store(), hostFor(props.store));
  const state = () => host()?.states().find((s) => s.id === props.extensionId);
  // A running extension registers its widgets a moment after it starts.
  const ready = () => !!host()?.running.get(props.extensionId)?.ready;
  const starting = () => !!state()?.running && !state()!.error && !ready();
  const onItsWay = createMemo(() => !host() || host()!.arriving(props.extensionId) || starting());
  // Each start gets the full wait, however long the extension was off before.
  const [waited, setWaited] = createSignal(false);
  createEffect(() => {
    if (!onItsWay()) return;
    const waiting = setTimeout(() => setWaited(true), ARRIVING_MS);
    onCleanup(() => { clearTimeout(waiting); setWaited(false); });
  });
  const arriving = () => onItsWay() && !waited();
  const name = () => state()?.manifest.name ?? "";

  async function turnOn() {
    const { confirmEnable } = await import("../screens/settings/extensions");
    const h = host();
    const s = state();
    if (h && s) await confirmEnable(h, s.manifest);
  }

  const close = () => <Button variant="link" size="sm" onClick={() => props.close()}>Close</Button>;
  const settings = () => <Button variant="link" size="sm" onClick={() => props.go(extensionSettingsRoute(props.extensionId))}>Open settings</Button>;

  return (
    <WidgetBody>
      <Switch>
        <Match when={arriving()}><WidgetEmpty text="Loading" /></Match>
        <Match when={!state()}><WidgetEmpty text="This widget's extension isn't installed" action={close()} /></Match>
        <Match when={!state()?.enabled}>
          <WidgetEmpty text={`${name()} is off`} action={
            <Show when={store().manager} fallback={settings()}><Button variant="link" size="sm" onClick={() => void turnOn()}>Turn it on</Button></Show>
          } />
        </Match>
        <Match when={ready()}><WidgetEmpty text={`${name()} no longer has this widget`} action={close()} /></Match>
        <Match when={true}><WidgetEmpty text={`${name()} couldn't start`} action={settings()} /></Match>
      </Switch>
    </WidgetBody>
  );
}
