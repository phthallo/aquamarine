import { createEffect, For, on, onMount, Show } from "solid-js";
import { NotebookPen, Plus, X } from "lucide-solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { useStore } from "../solid";
import { Answer } from "./ai_bar";
import { Composer } from "../ui/composer";
import { attempt } from "../notify";
import { followBottom } from "../follow_bottom";
import { CaptureConsent } from "./capture_consent";

export function CaptureChat(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page">; route: () => string; onClose: () => void }) {
  const store = useStore(props.store);
  const chat = () => (store(), props.store.captureChat);
  let input!: HTMLTextAreaElement;
  let list!: HTMLDivElement;

  const follow = followBottom(() => list);
  createEffect(on(() => chat().messages, (messages, before) => follow.reveal(!before || messages.length > before.length)));
  onMount(() => {
    input.focus();
    void props.store.captureChat.sweep();
  });
  const foundWhen = () => (chat().foundDay === store().today?.date ? "today's" : "yesterday's");

  return (
    <section class="capture-chat" data-ai-ui role="dialog" aria-label="Capture"
      onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) props.onClose(); }}>
      <header>
        <h2>Today</h2>
        <button type="button" class="tool" title="Open today's note" aria-label="Open today's note"
          onClick={() => attempt(async () => props.nav.page((await props.store.dailyPage()).id))}><NotebookPen size={16} /></button>
        <button type="button" class="tool" title="Close (Esc)" aria-label="Close" onClick={props.onClose}><X size={16} /></button>
      </header>
      <div class="capture-log" ref={list} aria-live="polite" onScroll={follow.onScroll}>
        <Show when={chat().found.length}>
          <section class="capture-found" aria-label="Tasks from the journal">
            <p>Not tasks yet, from {foundWhen()} journal</p>
            <For each={chat().found}>{(item) => (
              <div class="capture-found-item">
                <Show when={item.added} fallback={<>
                  <button type="button" class="chip" title={item.quote} onClick={() => attempt(() => props.store.captureChat.addFound(item.key))}><Plus size={12} />{item.title}</button>
                  <button type="button" class="tool" aria-label={`Dismiss ${item.title}`} title="Dismiss" onClick={() => attempt(() => props.store.captureChat.dismissFound(item.key))}><X size={14} /></button>
                </>}>
                  <span>Added “{item.title}”</span>
                  <button type="button" class="link" onClick={() => attempt(() => props.store.captureChat.dismissFound(item.key))}>Undo</button>
                </Show>
              </div>
            )}</For>
          </section>
        </Show>
        <Show when={chat().messages.length} fallback={<p class="capture-empty">Everything you write here goes into today's note.</p>}>
          <For each={chat().messages}>{(message, i) => (
            <div class="capture-turn">
              <p class="capture-mine">{message.text}</p>
              <div class="capture-meta">
                <Show when={message.written}>
                  <span>In today's note</span>
                  <button type="button" class="link" onClick={() => props.store.captureChat.unjournal(message.id)}>Undo</button>
                </Show>
                <Show when={message.leftOut}>
                  <span>Not in today's note</span>
                  <button type="button" class="link" onClick={() => props.store.captureChat.keep(message.id)}>Keep it there</button>
                </Show>
                <Show when={message.tasks}>{(n) => <span>{n() === 1 ? "Task added" : `${n()} tasks added`}</span>}</Show>
                <Show when={message.plain && !message.chip && !message.tasks}>
                  <button type="button" class="link" onClick={() => props.store.captureChat.toTask(message.id)}>Make it a task</button>
                </Show>
                <Show when={message.error}>{(error) => <span class="error">{error()}</span>}</Show>
              </div>
              <Show when={message.run}>{(run) => (
                <div class="capture-reply">
                  <Show when={run().status === "running"}><span class="capture-typing" aria-label="Working">…</span></Show>
                  <Show when={run().status === "failed"}><span class="error">{run().error || "The AI couldn't finish. Your words are in today's note."}</span></Show>
                  <Answer store={props.store} nav={props.nav} route={props.route} run={run()} latest={i() === chat().messages.length - 1 && run().status !== "running"}
                    send={(value) => void props.store.captureChat.send(value, { chip: true })} other={() => input.focus()} brief />
                </div>
              )}</Show>
            </div>
          )}</For>
        </Show>
      </div>
      <div class="capture-input">
        <CaptureConsent store={props.store} />
        <Composer placeholder="Write about your day" ref={(el) => (input = el)} onSend={(value) => void props.store.captureChat.send(value)} />
      </div>
    </section>
  );
}
