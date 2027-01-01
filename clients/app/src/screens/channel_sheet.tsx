// The sheet on the card of an agent's question or plan. Loaded with the first one.
import { createEffect } from "solid-js";
import { openQuestions, readSheet } from "../answer_sheet";
import { heldSheet } from "../channel_sheet";
import type { Channels, Question } from "../channels";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";
import { Sheet } from "./answer_sheet";

// `open` hears whether a part waits for a press.
export default function ChannelSheet(props: { store: Store; channels: Channels; question: Question; open: (open: boolean) => void }) {
  const store = useStore(props.store);
  const now = useNow();
  const run = heldSheet(props.channels, () => props.question);
  createEffect(() => {
    const sheet = run.sheet(), read = readSheet(sheet);
    now();
    props.open(!!read && openQuestions(store(), sheet, read).length > 0);
  });
  return <Sheet store={props.store} run={run} />;
}
