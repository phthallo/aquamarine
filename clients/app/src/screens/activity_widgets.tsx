// The Activity and Needs you widgets, loaded when a pane first shows one.
import { createEffect, createMemo, createResource, createSignal, For, Index, Show } from "solid-js";
import { useStore } from "../solid";
import { fetchActivity, type Receipt } from "../activity";
import { countLabel, needsCount, setCardToShow, setTodayTab, waitingCards } from "../needs";
import { overdueWords } from "../views/slipped";
import { needRows } from "../needs_rows";
import { rowsThatFit, useBox } from "~/ui/responsive";
import { textScale } from "../text_size";
import { WidgetBody, WidgetEmpty, WidgetFailed } from "~/ui/widget";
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
  // Null when it didn't load.
  const [page, { mutate, refetch }] = createResource(() => store().generation, () => fetchActivity(props.store.api, { limit: 20 }).then((p) => p.receipts, () => null));
  const shown = () => (page() ?? []).slice(0, rowsThatFit(box().height - PAD, ROW * textScale(), 6));
  const replace = (next: Receipt) => mutate((all) => all && all.map((r) => (r.id === next.id ? next : r)));
  return (
    <WidgetBody class="activity-widget" ref={setRoot}>
      <OpenButton head={props.head} label="Open Activity" onOpen={() => props.nav.open("activity")} />
      <Show when={page() === null}><WidgetFailed text="Activity didn't load" retry={refetch} /></Show>
      <Show when={page()}>
        <ul class="uc-receipt-list">
          <For each={shown()} fallback={<WidgetEmpty text="No changes yet" />}>{(r) => (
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
  const lines = createMemo(() => {
    store();
    const rows = needRows(props.store);
    return waitingCards(props.store).map((key) => ({ key, ...rows.get(key)! }));
  });
  const n = () => (store(), needsCount(props.store));
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const box = useBox(root);
  // 46 px is the body's padding and the count above the lines. Of these, those
  // that fit whole show, as one with a project is higher.
  const shown = () => rowsThatFit(box().height - 46 * textScale(), ROW * textScale(), 4);
  let list: HTMLUListElement | undefined;
  createEffect(() => {
    lines();
    const { height } = box();
    if (!height || !list) return;
    const end = root()!.getBoundingClientRect().bottom - PAD / 2;
    const all = [...list.children] as HTMLElement[];
    for (const li of all) li.hidden = false;
    const past = all.map((li, i) => i > 0 && li.getBoundingClientRect().bottom > end);
    all.forEach((li, i) => { li.hidden = past[i]!; });
  });
  return (
    <WidgetBody ref={setRoot} class="needs-widget">
      <OpenButton head={props.head} label="Open Needs you" onOpen={open} />
      <Show when={n()} fallback={<WidgetEmpty text={overdueWords(store()) ?? "Nothing needs you"} />}>
        <button type="button" class="needs-widget-count" onClick={open}>{countLabel(n())} need{n() === 1 ? "s" : ""} you</button>
        <ul class="needs-widget-list" ref={list}>
          <Index each={lines().slice(0, shown())}>{(line) => (
            <li><button type="button" onClick={() => { setCardToShow(line().key); open(); }}><span>{line().title}</span><Show when={line().project}>{(name) => <small>{name()}</small>}</Show><small>{line().why}</small></button></li>
          )}</Index>
        </ul>
      </Show>
    </WidgetBody>
  );
}
