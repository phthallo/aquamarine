import { createMemo, type JSX } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import { hostFor } from "../extensions/hosts";
import type { ExtensionHost } from "../extensions/host";
import { attempt } from "../notify";
import { setTrayAnswering, trayAnswering } from "../needs";
import { trayReplying } from "../unsent_replies";
import { todayDraft } from "../tray_draft";
import { DayTray, type TrayAnswer } from "./today_tray";
import type { Nav } from "./shell";

// The question the box answers. One withdrawn or replaced meanwhile ends the
// answer, because this looks it up and does not trust the picked ids.
export function questionAnswered(store: Store) {
  const p = trayAnswering();
  return (p && hostFor(store)?.trayRows(store.today?.date ?? "").find((r) => r.extensionId === p.extensionId && r.id === p.id)) || null;
}

const replied = (store: Store) => trayAnswering()?.answer?.(store);

// Whether Today's box answers a question, which keeps it beside Needs you.
export const boxAnswers = (store: Store) => !!replied(store) || !!questionAnswered(store) || !!trayReplying(store);

// Today's tray. Needs you lists the questions that extensions and the AI ask;
// Answer and Reply there turn this box to the question.
export function TodayTray(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page" | "ai"> & Partial<Pick<Nav, "open">>; date: string; hidden?: boolean; children?: JSX.Element }) {
  const store = useStore(props.store);
  const offer = createMemo(() => questionAnswered(store()));
  const draft = todayDraft(props.store);
  let sending = false;
  const answer = createMemo((): TrayAnswer | null => {
    const o = offer();
    if (!o) return replied(store()) ?? null;
    return {
      question: o.text,
      label: `Answer: ${o.text}`,
      placeholder: o.placeholder || "Answer",
      async send(text) {
        if (sending) return false;
        sending = true;
        try {
          const ok = await attempt(() => (hostFor(props.store) as ExtensionHost).answerTray(o.extensionId, o.id, text.trim()));
          if (ok) setTrayAnswering(null);
          return ok;
        } finally {
          sending = false;
        }
      },
      cancel: () => setTrayAnswering(null)
    };
  });
  return (
    <DayTray store={props.store} nav={props.nav} date={props.date} offset={0} draft={draft()} answer={answer()} hidden={props.hidden}>
      {props.children}
    </DayTray>
  );
}
