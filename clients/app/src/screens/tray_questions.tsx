import { createSignal, For, Show } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import { hostFor } from "../extensions/hosts";
import type { ExtensionHost, TrayOffer } from "../extensions/host";
import { attempt } from "../notify";
import { Button } from "~/ui/button";
import { MoreMenu } from "./settings/row";

// The questions extensions offer Today's tray, one row per extension.
export function TrayQuestions(props: { store: Store }) {
  const store = useStore(props.store);
  const host = () => (store(), hostFor(props.store));
  const today = () => store().today?.date ?? "";
  return <For each={host()?.trayRows(today()) ?? []}>{(offer) => <Question store={props.store} offer={offer} today={today()} />}</For>;
}

function Question(props: { store: Store; offer: TrayOffer; today: string }) {
  const [open, setOpen] = createSignal(false);
  const [text, setText] = createSignal("");
  // The row only shows while a host offers it.
  const host = () => hostFor(props.store) as ExtensionHost;
  async function save(e: Event) {
    e.preventDefault();
    if (text().trim() && await attempt(() => host().answerTray(props.offer.extensionId, props.offer.id, text().trim()))) setText("");
  }
  return (
    <div class="tray-question" data-extension={props.offer.extensionId}>
      <p>{props.offer.text}</p>
      <Show when={open()} fallback={
        <div class="tray-question-actions">
          <Button variant="outline" size="sm" onClick={() => setOpen(true)}>Answer</Button>
          <Button variant="ghost" size="sm" onClick={() => host().trayNotNow(props.offer.extensionId, props.offer.id, props.today)}>Not now</Button>
          <MoreMenu label={`${props.offer.extensionName} questions`} actions={[{ label: "Stop asking", run: () => host().trayStop(props.offer.extensionId) }]} />
        </div>
      }>
        <form class="tray-question-form" onSubmit={save}>
          <textarea rows={2} aria-label={props.offer.text} placeholder={props.offer.placeholder} value={text()} onInput={(e) => setText(e.currentTarget.value)}
            ref={(el) => queueMicrotask(() => el.focus())}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } else if (e.key === "Escape") setOpen(false); }} />
          <div class="tray-question-actions">
            <Button type="submit" size="sm" disabled={!text().trim()}>Save</Button>
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </form>
      </Show>
    </div>
  );
}
