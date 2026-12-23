import { createMemo, type JSX } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import { hostFor } from "../extensions/hosts";
import type { ExtensionHost } from "../extensions/host";
import { attempt } from "../notify";
import { setTrayAnswering, trayAnswering } from "../needs";
import { todayDraft } from "../tray_draft";
import { DayTray, type TrayAnswer } from "./today_tray";
import type { Nav } from "./shell";

// Today's tray. Needs you lists the questions extensions offer; Answer there
// turns this box to the question.
export function TodayTray(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page" | "ai"> & Partial<Pick<Nav, "open">>; date: string; children?: JSX.Element }) {
  const store = useStore(props.store);
  const host = () => (store(), hostFor(props.store));
  const today = () => store().today?.date ?? "";
  const rows = () => host()?.trayRows(today()) ?? [];
  // A question withdrawn or replaced while it is being answered ends the
  // answer, because the box follows this memo and not the picked ids.
  const offer = createMemo(() => {
    const p = trayAnswering();
    return (p && rows().find((r) => r.extensionId === p.extensionId && r.id === p.id)) || null;
  });
  const draft = todayDraft(props.store);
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
    <DayTray store={props.store} nav={props.nav} date={props.date} offset={0} draft={draft()} answer={answer()}>
      {props.children}
    </DayTray>
  );
}
