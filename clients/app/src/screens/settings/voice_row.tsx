import { createMemo, Show } from "solid-js";
import { agreedTo, saveAnswer, voiceService } from "../../speech";
import type { Store } from "../../store";
import { SwitchRow } from "./row";

// Takes back the answer to the write box's question about the browser's
// service. Without one there is no row. Once shown, the row stays while the
// page is open, so that it doesn't disappear under the pointer.
export function VoiceRow(props: { store: Store }) {
  const service = voiceService();
  const account = () => props.store.accountId ?? "";
  const agreed = () => !!service && agreedTo(service, account());
  const shown = createMemo<boolean>((was) => was || agreed(), false);
  return (
    <Show when={shown() && service}>{(s) => (
      <SwitchRow label={`Voice typing through ${s().name}`} checked={agreed()} onChange={(next) => saveAnswer(s(), account(), next)} />
    )}</Show>
  );
}
