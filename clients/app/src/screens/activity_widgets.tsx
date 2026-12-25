// The Activity and Needs you widgets, loaded when a pane first shows one.
import { createResource, createSignal, For, Index, Show } from "solid-js";
import { useStore } from "../solid";
import { fetchActivity, type Receipt } from "../activity";
import { countLabel, needsCount, proposalSets, setQuestionToShow, setTitle, setTodayTab, waitingQuestions } from "../needs";
import { rowsThatFit, useBox } from "~/ui/responsive";
import { WidgetBody, WidgetEmpty } from "~/ui/widget";
import { ReceiptLine } from "./receipts";
import { OpenButton, type WidgetProps } from "./widgets";

import "../styles/activity.css";

const ROW = 52;
const PAD = 16;

// The latest receipts, as many as fit the tile.
export function ActivityWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const box = useBox(root);
  const [page, { mutate }] = createResource(() => store().generation, () => fetchActivity(props.store.api, { limit: 20 }).then((p) => p.receipts));
  const shown = () => (page() ?? []).slice(0, rowsThatFit(box().height - PAD, ROW, 6));
  const replace = (next: Receipt) => mutate((all) => all?.map((r) => (r.id === next.id ? next : r)));
  return (
    <WidgetBody class="activity-widget" ref={setRoot}>
      <OpenButton head={props.head} label="Open Activity" onOpen={() => props.nav.open("activity")} />
      <Show when={!page.loading || page()}>
        <ul class="uc-receipt-list">
          <For each={shown()} fallback={<WidgetEmpty text={page.error ? "Activity didn't load" : "No changes yet"} />}>{(r) => (
            <ReceiptLine store={props.store} nav={props.nav} receipt={r} onChange={replace} />
          )}</For>
        </ul>
      </Show>
    </WidgetBody>
  );
}

// How many things wait, and the first few, each opening Today's Needs you tab.
export function NeedsWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const open = () => { setTodayTab("needs"); props.nav.open("today"); };
  const lines = (): { text: string; id?: string }[] => {
    store();
    return [
      // As the tab names them: by agent, then the set's title, which may
      // have a colon of its own ("Change task “Pay rent”: priority").
      ...proposalSets(props.store).map((set) => ({ text: `${set[0].agent?.name ?? set[0].booking ?? set[0].workflow_name ?? set[0].client ?? "AI"} · ${setTitle(props.store, set)}` })),
      ...waitingQuestions(props.store)
    ];
  };
  const n = () => (store(), needsCount(props.store));
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const box = useBox(root);
  // 46 px is the body's padding and the count above the lines.
  const shown = () => rowsThatFit(box().height - 46, 36, 4);
  return (
    <WidgetBody ref={setRoot} class="needs-widget">
      <OpenButton head={props.head} label="Open Needs you" onOpen={open} />
      <Show when={n()} fallback={<WidgetEmpty text="Nothing needs you" />}>
        <button type="button" class="needs-widget-count" onClick={open}>{countLabel(n())} need{n() === 1 ? "s" : ""} you</button>
        <ul class="needs-widget-list">
          <Index each={lines().slice(0, shown())}>{(line) => (
            <li><button type="button" onClick={() => { setQuestionToShow(line().id ?? null); open(); }}>{line().text}</button></li>
          )}</Index>
        </ul>
      </Show>
    </WidgetBody>
  );
}
