import { createSignal, For, Show } from "solid-js";
import { mountScreen } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Answer } from "../types";
import { ApiError } from "../api";
import { Button } from "~/ui/button";
import { render } from "../markdown";

export function Ask(props: { store: Store }) {
  const [question, setQuestion] = createSignal("");
  const [answer, setAnswer] = createSignal<Answer | null>(null);
  const [error, setError] = createSignal("");
  const [notSetUp, setNotSetUp] = createSignal(false);
  const [asking, setAsking] = createSignal(false);

  async function ask() {
    const q = question().trim();
    if (!q || asking()) return;
    setAsking(true);
    setError("");
    try {
      setAnswer(await props.store.api.ask(q));
    } catch (e) {
      setAnswer(null);
      if (e instanceof ApiError && e.status === 403) setNotSetUp(true);
      else setError((e as Error).message);
    } finally {
      setAsking(false);
    }
  }

  return (
    <>
      <header>
        <h1>Ask</h1>
      </header>
      <form class="ask-form" onSubmit={(e) => { e.preventDefault(); ask(); }}>
        <input
          type="search"
          class="search-box"
          placeholder="Ask your notes"
          aria-label="Question"
          autocomplete="off"
          maxlength="1000"
          value={question()}
          onInput={(e) => setQuestion(e.currentTarget.value)}
          ref={(el) => queueMicrotask(() => el.focus())}
        />
        <Button type="submit" disabled={asking() || !question().trim()}>{asking() ? "Asking" : "Ask"}</Button>
      </form>
      <Show when={notSetUp()}>
        <p class="empty"><strong>Ask is not set up for this workspace.</strong><br />Add a model key under Settings &gt; Ask, then come back here.</p>
      </Show>
      <Show when={error()}><p class="empty error">{error()}</p></Show>
      <Show when={answer()}>{(a) => (
        <>
          <article class="prose ask-answer" innerHTML={render(a().answer)} />
          <Show when={a().sources.length}>
            <section class="section">
              <h2>From</h2>
              <For each={a().sources}>{(p) => (
                <a class="page-row" href={`#/page/${p.id}`}>
                  <span class="icon">{p.icon || "▭"}</span>
                  <span class="title">{p.title}</span>
                </a>
              )}</For>
            </section>
          </Show>
        </>
      )}</Show>
      <Show when={!answer() && !error() && !notSetUp()}>
        <p class="empty">Answers come from the pages that match your question.</p>
      </Show>
    </>
  );
}

export function askScreen(store: Store, _nav: Nav): Screen {
  return mountScreen(() => <Ask store={store} />);
}
