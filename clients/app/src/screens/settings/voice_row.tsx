import { createMemo, Show } from "solid-js";
import { agreedTo, saveAnswer, voiceService } from "../../speech";
import type { Store } from "../../store";
import { personKey } from "../../suggest_setting";
import { SwitchRow } from "./row";

// Takes back the answer to the write box's question about the browser's
// service. Without one there is no row. Once shown, the row stays while the
// page is open, so that it doesn't disappear under the pointer. A browser that
// listens on the device has the row too, because the box uses the service when
// the device refuses the language.
export function VoiceRow(props: { store: Store }) {
  const service = voiceService();
  const person = () => personKey(props.store) ?? "";
  const agreed = () => !!service && agreedTo(service, person());
  const shown = createMemo<boolean>((was) => was || agreed(), false);
  return (
    <Show when={shown() && service}>{(s) => (
      <SwitchRow label={`Use ${s().name} for voice`} checked={agreed()} onChange={(next) => saveAnswer(s(), person(), next)} />
    )}</Show>
  );
}
