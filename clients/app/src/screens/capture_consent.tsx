import { Show, type JSX } from "solid-js";
import { linksAsked } from "../saved_consent";
import { useStore } from "../solid";
import type { Store } from "../store";
import { Button } from "../ui/button";
import { useMedia } from "../ui/responsive";

// The buttons go with the answer, so the focus goes to the box, except on
// touch, where that opens the keyboard.
function Question(props: { children: JSX.Element; onAnswer: (allowed: boolean) => void; focusBox?: (() => void) | undefined }) {
  const noHover = useMedia("(hover: none)");
  const answer = (allowed: boolean) => {
    props.onAnswer(allowed);
    if (!noHover()) props.focusBox?.();
  };
  return (
    <div class="capture-consent flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2.5 text-sm" role="status">
      <span class="min-w-0 flex-1">{props.children}</span>
      <span class="flex gap-2">
        <Button variant="outline" size="sm" onClick={() => answer(true)}>Allow</Button>
        <Button variant="ghost" size="sm" onClick={() => answer(false)}>Not now</Button>
      </span>
    </div>
  );
}

// Asked once per AI host before the assistant reads what is written to an
// encrypted workspace's journal.
export function CaptureConsent(props: { store: Store; focusBox?: () => void }) {
  const store = useStore(props.store);
  const asked = () => (store(), props.store.captureChat.consent);
  return (
    <Show when={asked()}>{(endpoint) => (
      <Question focusBox={props.focusBox} onAnswer={(allowed) => (allowed ? props.store.captureChat.allowAi() : props.store.captureChat.declineAi())}>
        This is encrypted, so the assistant didn't read it. To let it, what you write, your folder and note titles, the names of your workflows, and the names of records you ask about are sent without encryption to the server and to {endpoint().name} ({endpoint().host}). The server opens links you write, and the page text goes to {endpoint().name} too.
      </Question>
    )}</Show>
  );
}

// Asked once in an encrypted workspace before the server opens a link kept in
// Saved, after the AI's question when both wait.
export function LinksConsent(props: { store: Store; focusBox: () => void }) {
  const store = useStore(props.store);
  const asked = () => (store(), linksAsked(props.store) && !props.store.captureChat.consent);
  return (
    <Show when={asked()}>
      <Question focusBox={props.focusBox} onAnswer={(allowed) => void import("../saved").then((m) => m.answerForLinks(props.store, allowed))}>
        The link isn't read yet. To save a page's text, the server has to open the link. It sees the address and the text, and keeps neither.
      </Question>
    </Show>
  );
}
