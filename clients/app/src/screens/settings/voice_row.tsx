import { createMemo, createSignal, onMount, Show } from "solid-js";
import { attempt, notice } from "../../notify";
import { inTauri } from "../../platform";
import { agreedTo, saveAnswer, voiceService } from "../../speech";
import { modelSize, removeModel } from "../../speech_desktop";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import { personKey } from "../../suggest_setting";
import { Button } from "../../ui/button";
import { Row, SwitchRow } from "./row";

export const VoiceRow = (props: { store: Store }) => (inTauri() ? <ModelRow /> : <ServiceRow store={props.store} />);

// The desktop app on Linux only, and only while the model or a part of it
// takes space. Other platforms answer with an error.
function ModelRow() {
  const [size, setSize] = createSignal<string>();
  onMount(() => { modelSize().then(setSize, () => {}); });
  const remove = () => attempt(async () => {
    await removeModel();
    setSize();
    notice({ text: "Speech model removed" });
  });
  return (
    <Show when={size()}>
      <Row label="Speech model" hint={size()}>
        <Button size="sm" variant="outline" aria-label="Remove the speech model" onClick={remove}>Remove</Button>
      </Row>
    </Show>
  );
}

// Takes back the answer to the write box's question about the browser's
// service. Without one there is no row. Once shown, the row stays while the
// page is open for that person, so that it doesn't disappear under the
// pointer, and is disabled while nobody is known. A browser that
// listens on the device has the row too, because the box uses the service when
// the device refuses the language.
function ServiceRow(props: { store: Store }) {
  const service = voiceService();
  const store = useStore(props.store);
  const person = () => personKey(store()) ?? "";
  const agreed = () => !!service && agreedTo(service, person());
  const last = createMemo<string>((was) => (agreed() ? person() : was), "");
  const shown = () => !!last() && (!person() || person() === last());
  return (
    <Show when={shown() && service}>{(s) => (
      <SwitchRow label={`Use ${s().name} for voice`} checked={agreed()} disabled={!person()} onChange={(next) => saveAnswer(s(), person(), next)} />
    )}</Show>
  );
}
