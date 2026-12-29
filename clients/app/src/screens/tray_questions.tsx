import { createMemo, createSignal, type JSX } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import { hostFor } from "../extensions/hosts";
import type { ExtensionHost } from "../extensions/host";
import { attempt } from "../notify";
import { laterKey, listShown, offersOf, quoteTitle, setTrayAnswering, trayAnswering } from "../needs";
import { todayDraft } from "../tray_draft";
import { DayTray, type TrayAnswer } from "./today_tray";
import type { Nav } from "./shell";

// The extension's question the box answers. One replaced meanwhile ends the
// answer, because this looks it up and does not trust the picked ids.
function questionAnswered(store: Store) {
  const p = trayAnswering();
  return (p && offersOf(store).find((r) => r.extensionId === p.extensionId && r.id === p.id)) || null;
}

const replied = (store: Store) => trayAnswering()?.answer?.(store);

// Today's tray. Needs you lists the questions that extensions and the AI ask,
// and turns this box to them. `bare`: only the box, under its question's card.
export function TodayTray(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page" | "ai"> & Partial<Pick<Nav, "open">>; date: string; hidden?: boolean; bare?: boolean; children?: JSX.Element }) {
  const store = useStore(props.store);
  const offer = createMemo(() => questionAnswered(store()));
  const draft = todayDraft(props.store);
  let sending = false;
  const answer = createMemo((): TrayAnswer | null => {
    const o = offer();
    if (!o) return replied(store()) ?? null;
    const key = laterKey.offer(o), { answers } = draft();
    const typed = answers.get(key) ?? answers.set(key, { offer: o, words: createSignal("") }).get(key)!;
    return {
      question: o.text,
      label: `Answer: ${o.text}`,
      placeholder: props.bare ? `Reply to ${o.extensionName}` : o.placeholder || "Answer",
      text: typed.words,
      error: () => o.gone,
      async send(text) {
        if (sending || o.gone) return false;
        sending = true;
        const said = listShown()?.decided(key);
        try {
          const ok = await attempt(() => (hostFor(props.store) as ExtensionHost).answerTray(o.extensionId, o.id, text.trim()));
          if (ok) {
            if (trayAnswering()?.id === o.id) setTrayAnswering(null);
            said?.(`Answered ${quoteTitle(o.text)}`);
          }
          return ok;
        } finally {
          sending = false;
        }
      },
      cancel: () => setTrayAnswering(null)
    };
  });
  return (
    <DayTray store={props.store} nav={props.nav} date={props.date} offset={0} draft={draft()} answer={answer()} hidden={props.hidden} bare={props.bare}>
      {props.children}
    </DayTray>
  );
}
