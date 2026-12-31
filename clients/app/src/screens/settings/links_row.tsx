import { Show } from "solid-js";
import { linksAnswer } from "../../saved_consent";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import { SwitchRow } from "./row";

// Changes the answer to the question about links kept in Saved or put on a canvas. Without an
// answer there is no row.
export function LinksRow(props: { store: Store }) {
  const store = useStore(props.store);
  const answer = () => (store(), linksAnswer(props.store));
  return (
    <Show when={answer()}>
      <SwitchRow label="Server opens links you add" checked={answer() === "allowed"} onChange={(next) => void import("../../saved").then((m) => m.answerForLinks(props.store, next))} />
    </Show>
  );
}
