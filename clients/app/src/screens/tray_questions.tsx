import { createEffect, createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import { hostFor } from "../extensions/hosts";
import type { ExtensionHost, TrayOffer } from "../extensions/host";
import { attempt } from "../notify";
import { Button } from "~/ui/button";
import { MoreMenu } from "./settings/row";
import { DayTray, type TrayAnswer } from "./today_tray";
import type { Nav } from "./shell";

// Today's tray with the questions extensions offer, one row per extension,
// above the box. Answer turns the box to that question.
export function TodayTray(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page" | "ai">; date: string; children?: JSX.Element }) {
  const store = useStore(props.store);
  const host = () => (store(), hostFor(props.store));
  const today = () => store().today?.date ?? "";
  const rows = () => host()?.trayRows(today()) ?? [];
  const [picked, setPicked] = createSignal<{ extensionId: string; id: string } | null>(null);
  const offer = createMemo(() => {
    const p = picked();
    return (p && rows().find((r) => r.extensionId === p.extensionId && r.id === p.id)) || null;
  });
  // A question withdrawn or replaced while it is being answered ends the answer.
  createEffect(() => { if (picked() && !offer()) setPicked(null); });
  let sending = false;
  const answer = createMemo((): TrayAnswer | null => {
    const o = offer();
    if (!o) return null;
    return {
      question: o.text,
      label: `Answer: ${o.text}`,
      placeholder: o.placeholder || "Answer",
      async send(text) {
        if (sending) return false;
        sending = true;
        try {
          const ok = await attempt(() => (hostFor(props.store) as ExtensionHost).answerTray(o.extensionId, o.id, text.trim()));
          if (ok) setPicked(null);
          return ok;
        } finally {
          sending = false;
        }
      },
      cancel: () => setPicked(null)
    };
  });
  return (
    <DayTray store={props.store} nav={props.nav} date={props.date} offset={0} answer={answer()}>
      {props.children}
      <For each={rows()}>{(row) => (
        <Show when={row !== offer()}>
          <Question store={props.store} offer={row} today={today()} answer={() => setPicked({ extensionId: row.extensionId, id: row.id })} />
        </Show>
      )}</For>
    </DayTray>
  );
}

function Question(props: { store: Store; offer: TrayOffer; today: string; answer: () => void }) {
  // The row only shows while a host offers it.
  const host = () => hostFor(props.store) as ExtensionHost;
  return (
    <div class="tray-question" data-extension={props.offer.extensionId}>
      <p>{props.offer.text}</p>
      <div class="tray-question-actions">
        <Button variant="outline" size="sm" onClick={() => props.answer()}>Answer</Button>
        <Button variant="ghost" size="sm" onClick={() => host().trayNotNow(props.offer.extensionId, props.offer.id, props.today)}>Not now</Button>
        <MoreMenu label={`${props.offer.extensionName} questions`} actions={[{ label: "Stop asking", run: () => host().trayStop(props.offer.extensionId) }]} />
      </div>
    </div>
  );
}
