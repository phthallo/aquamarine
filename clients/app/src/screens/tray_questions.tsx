import { createMemo, createSignal, For, type JSX, lazy, Show, Suspense } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import { hostFor } from "../extensions/hosts";
import type { ExtensionHost, TrayOffer } from "../extensions/host";
import { attempt } from "../notify";
import { X } from "lucide-solid";
import { IconButton } from "~/ui/icon-button";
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
  const proposals = () => host()?.peopleProposals(today()) ?? [];
  // Mounted from the first proposal on, so a done line outlives its proposal.
  const proposing = createMemo((was: boolean) => was || proposals().length > 0, false);
  const PeopleProposals = lazy(() => (hostFor(props.store) as ExtensionHost).peopleProposalView());
  const [picked, setPicked] = createSignal<{ extensionId: string; id: string } | null>(null);
  // A question withdrawn or replaced while it is being answered ends the
  // answer, because the box follows this memo and not `picked`.
  const offer = createMemo(() => {
    const p = picked();
    return (p && rows().find((r) => r.extensionId === p.extensionId && r.id === p.id)) || null;
  });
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
      <Show when={proposing() && host()}>{(h) => (
        <Suspense>
          <PeopleProposals store={props.store} host={h()} proposals={proposals()} go={(route) => props.nav.go(route)} />
        </Suspense>
      )}</Show>
      <For each={rows()}>{(row) => (
        <Show when={row !== offer()}>
          <Question store={props.store} offer={row} today={today()} answer={() => setPicked({ extensionId: row.extensionId, id: row.id })} />
        </Show>
      )}</For>
    </DayTray>
  );
}

// One quiet line: the question is the button that turns the box to
// answering it.
function Question(props: { store: Store; offer: TrayOffer; today: string; answer: () => void }) {
  // The row only shows while a host offers it.
  const host = () => hostFor(props.store) as ExtensionHost;
  const notNow = () => host().trayNotNow(props.offer.extensionId, props.offer.id, props.today);
  return (
    <div class="tray-question tray-ask" data-extension={props.offer.extensionId}>
      {/* One button, so the question wraps as text does. */}
      <button type="button" class="tray-ask-text" onClick={() => props.answer()}>
        {props.offer.extensionName} asks: <span>{props.offer.text}</span>
      </button>
      <IconButton label="Not now" size="sm" onClick={notNow}><X size={14} aria-hidden="true" /></IconButton>
      <MoreMenu label={`${props.offer.extensionName} questions`} actions={[{ label: "Not now", run: notNow }, { label: "Stop asking", run: () => host().trayStop(props.offer.extensionId) }]} />
    </div>
  );
}
