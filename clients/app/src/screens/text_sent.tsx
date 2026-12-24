import { createResource, onCleanup } from "solid-js";
import type { Store } from "../store";
import { useStore } from "../solid";
import { CORE, keysFor } from "../collection_keys";
import { agreedHosts, captureAiAgreed, notesSealed, providerEndpoint, type AiEndpoint } from "../suggest_setting";
import "../styles/text_sent.css";

const AGAIN = 5000;

// Which part of a question `check` finds encrypted, and the AI host that
// would receive it; undefined until both are known for this `key`. A failed
// request is made again after a while, and `failed` until one succeeds.
// `wanted` false leaves the host out. While it is asked again for the same
// key, the last answer stays and `checking` is true.
export function sealedPart<T extends string>(store: Store, key: () => string | false, check: () => Promise<T | false>, wanted = () => true) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;
  onCleanup(() => { gone = true; clearTimeout(timer); });
  const [answer, { refetch }] = createResource(key, async (asked) => {
    clearTimeout(timer);
    const found: { asked: string; part: T | false; endpoint: AiEndpoint | null; failed?: boolean } = { asked, part: false, endpoint: null };
    try {
      found.part = await check();
      if (found.part && wanted()) found.endpoint = providerEndpoint(await store.api.aiSettings());
    } catch {
      found.failed = true;
      if (!gone) timer = setTimeout(() => void refetch(), AGAIN);
    }
    return found;
  });
  return Object.assign(() => {
    // Reading the answer before there is one would suspend the screen.
    const known = answer.state === "ready" || answer.state === "refreshing" ? answer.latest : undefined;
    return known && known.asked === key() ? known : undefined;
  }, { checking: () => answer.loading });
}

// Whether the notes are encrypted without the opt-in that sends their text
// to the AI. Asked only while `when` holds, and "asking" until it is known
// for notes this device takes as encrypted. An opt-in is checked again each
// time and after a held question, because the AI host can have changed.
export function sealedNotes(store: Store, when: () => boolean): () => boolean | "failed" | "asking" | undefined {
  const changed = useStore(store);
  // The host is needed only to compare it with those agreed to.
  const agreed = () => agreedHosts(store, "entries").length > 0;
  const answer = sealedPart(store, () => when() && JSON.stringify([keysFor(changed()).encrypted(CORE, "pages"), agreed(), changed().ai.held]),
    async () => (await notesSealed(store)) && "text", agreed);
  return () => {
    const known = answer();
    if (!known) return when() && keysFor(changed()).encrypted(CORE, "pages") ? "asking" : undefined;
    if (!known.part) return false;
    if (known.failed) return "failed";
    if (!known.endpoint || !captureAiAgreed(store, known.endpoint)) return true;
    return answer.checking() ? "asking" : false;
  };
}

export const TEXT_SENT = "The selected text will be sent to your AI model.";

// Said beside a question that takes highlighted text along where notes are
// encrypted. The element is always there, so that a screen reader announces
// the line as it comes, also while focus is in the field; the field names
// `id` in its `aria-describedby`. `hint` takes the place while it isn't said.
export function TextSent(props: { shown: boolean; id?: string; class?: string; hint?: string }) {
  return <p id={props.id} class={props.class ?? "text-sent"} role="status">{props.shown ? TEXT_SENT : props.hint ?? ""}</p>;
}
