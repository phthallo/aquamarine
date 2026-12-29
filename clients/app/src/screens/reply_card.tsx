// A message to another person that waits in Needs you: what it answers, read
// from the service now, the draft in full, and Send with Undo
// (reply_send.ts).
import { createComputed, createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import type { Store } from "../store";
import type { AiAction, ReplyThread } from "../types";
import { useStore } from "../solid";
import { fmtDay, parseTime } from "../format";
import { dayOf } from "../zone";
import { todayOf } from "../needs";
import { conversationOf, draftOf, flowOf, follow, loadConversation, online, RECHECK_MS, saveDraft, sentTo, setDraft, showCard, signedOut, startSend, titleOf, undoSend } from "../reply_send";
import { Button } from "~/ui/button";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { NARROW, useMedia } from "~/ui/responsive";

import "../styles/reply_card.css";

const MESSAGE = {
  draft: false, send: "Send", again: "Send again", anyway: "Send anyway", sending: "Sending", not: "Not sent.",
  unconfirmed: "didn’t confirm this message, so it may have been sent. Check the conversation before you send it again."
};
const DRAFT = {
  draft: true, send: "Save draft", again: "Save again", anyway: "Save anyway", sending: "Saving", not: "Not saved.",
  unconfirmed: "didn’t confirm this draft, so it may have been saved. Check for it there before you save it again."
};

export default function ReplyCard(props: {
  store: Store;
  action: AiAction;
  primary: boolean;
  // Who drafted it.
  from: string;
  // Drawn, but out of sight: a wait to send then has its notice.
  away: boolean;
  ref: (el: HTMLElement) => void;
  dismiss: (title: string) => void;
  sent: (text: string, link: string) => void;
  go: (route: string) => void;
}) {
  const store = useStore(props.store);
  // Kept while the card goes: the action is then decided.
  const action = createMemo((last: AiAction) => {
    const now = store().ai.latest(props.action);
    return now.reply ? now : last;
  }, props.action);
  const id = props.action.id;
  const words = props.action.reply!.draft ? DRAFT : MESSAGE;
  const reply = () => action().reply!;
  const talk = () => conversationOf(id);
  const thread = () => talk()?.thread;
  const flow = () => flowOf(id);
  const at = createMemo(() => {
    const now = flow()?.at;
    if (now === "waiting" || now === "sending") return now;
    if (reply().state === "sending") return "elsewhere";
    if (now === "unanswered" || reply().state === "unconfirmed") return "unconfirmed";
    return now ?? "ready";
  });
  // The conversation could not be read: only reconnecting helps, or else
  // reading it again, whether or not an earlier reading still shows.
  const lost = () => signedOut(talk());
  const unread = () => !lost() && online() && !!talk()?.error;
  const text = () => draftOf(action());
  const title = () => titleOf(action(), thread());
  const link = () => thread()?.link;
  const [editing, setEditing] = createSignal(false);
  const narrow = useMedia(NARROW);
  const tooLong = () => [...text()].length > reply().limit;
  // The service said neither who it goes to nor where.
  const unnamed = () => !!thread() && !thread()!.person && !thread()!.channel;
  // Refused for a newer message, and the text is still the same.
  const outdated = () => {
    const f = flow();
    return f?.at === "newer" && f.text === text();
  };
  const inline = () => editing() && !narrow();
  const canSend = () => online() && !!thread() && !unnamed() && !talk()?.error && !talk()?.loading && !!text().trim() && !tooLong();

  let card!: HTMLElement;
  // The button pressed goes as the card changes, so the next one takes the
  // focus.
  const focusNext = () => queueMicrotask(() => card.querySelector<HTMLElement>("[data-next]")?.focus());
  // The same when the change came by itself. Whether the focus was in the
  // card is read before its buttons change.
  let focused = false;
  createComputed(on(at, () => { focused = card?.contains(document.activeElement); }, { defer: true }));
  createEffect(on(at, () => {
    const now = document.activeElement;
    if (!focused || (now !== card && card.contains(now))) return;
    card.querySelector<HTMLElement>("[data-next]")?.focus();
    // None yet, or it is disabled.
    if (!card.contains(document.activeElement)) card.focus();
  }, { defer: true }));

  onMount(() => {
    void loadConversation(props.store, id);
  });
  createEffect(() => { if (!props.away) onCleanup(showCard(id, (name, to) => props.sent(sentTo(words.draft, name), to))); });
  // What was sent may show in the conversation, which tells the member
  // whether to send it again.
  createEffect(on(at, (now) => { if (now === "unconfirmed") void loadConversation(props.store, id); }, { defer: true }));
  createEffect(() => {
    if (at() !== "elsewhere") return;
    const timer = setInterval(() => void follow(props.store, action()), RECHECK_MS);
    onCleanup(() => clearInterval(timer));
  });
  // Back online: the conversation that could not be read is asked for again.
  createEffect(on(online, (now) => { if (now && talk()?.error) void loadConversation(props.store, id); }, { defer: true }));

  const send = () => {
    if (!canSend()) return;
    setEditing(false);
    startSend(props.store, action(), text(), thread()!);
    focusNext();
  };
  const done = () => {
    setEditing(false);
    if (!text().trim()) setDraft(props.store, action(), null);
    else if (!tooLong()) void saveDraft(props.store, action());
    focusNext();
  };
  const dismiss = () => props.dismiss(title());
  const reload = async () => {
    // The button is disabled meanwhile and would drop the focus.
    card.focus();
    await loadConversation(props.store, id);
    if (document.activeElement === card) focusNext();
  };

  const status = () => {
    const f = flow();
    const why = online() ? talk()?.error ?? "" : "You’re offline.";
    if (at() === "unconfirmed") return { bad: false, text: `${reply().service} ${words.unconfirmed} ${why}`.trim() };
    if (lost()) return { bad: false, text: `${talk()!.unsent ? `${words.not} ` : ""}${talk()!.error}` };
    if (unread()) return { bad: true, text: `${f?.at === "failed" || f?.at === "newer" ? `${words.not} ` : ""}${why}` };
    if (unnamed()) return { bad: false, text: `${reply().service} didn’t say who this goes to.` };
    if (tooLong()) return { bad: true, text: `Keep it under ${reply().limit} characters.` };
    if (f?.at === "failed") return { bad: true, text: `${words.not} ${f.error}` };
    if (f?.at === "newer") return { bad: false, text: `${words.not} There’s a newer message.` };
    return why ? { bad: false, text: why } : null;
  };
  const Edit = (p: { main?: boolean }) => <Button size="sm" variant={p.main ? main() : "ghost"} data-key="e" data-next={p.main ? "" : undefined} onClick={() => { setEditing(true); if (!narrow()) focusNext(); }}>Edit</Button>;
  const Dismiss = () => <Button size="sm" variant="ghost" data-key="d" onClick={dismiss}>Dismiss</Button>;
  const main = () => (props.primary ? "default" as const : "outline" as const);
  const OpenMain = () => <Button as="a" size="sm" variant={main()} data-key="a" data-next href={link()} target="_blank" rel="noopener noreferrer">Open in {reply().service}</Button>;
  // Puts right a conversation that could not be read. It never sends, and
  // beside "may have been sent" its name must not suggest that it does.
  // `quiet`: another button is the main one.
  const Recover = (p: { quiet?: boolean }) => <Button size="sm" variant={p.quiet ? "ghost" : main()} data-key={p.quiet ? undefined : "a"} data-next={p.quiet ? undefined : ""} disabled={!lost() && talk()?.loading}
    onClick={() => (lost() ? props.go(`settings/integrations/${reply().service.toLowerCase()}`) : void reload())}>{lost() ? "Reconnect" : at() === "unconfirmed" ? "Reload" : "Try again"}</Button>;

  return (
    <section class="needs-card reply-card" data-need data-reply={id} tabindex="-1" aria-label={title()} ref={(el) => { card = el; props.ref(el); }}>
      <p class="needs-from">{props.from}</p>
      <p class="reply-title">{title()}</p>
      <Show when={thread()?.address}>{(address) => <p class="reply-by reply-to" data-untrusted="true">{[address(), thread()!.subject].filter(Boolean).join(" · ")}</p>}</Show>
      <Show when={thread()} fallback={<Show when={talk()?.loading}><p class="reply-by">Loading the conversation…</p></Show>}>
        {(t) => <Messages store={props.store} thread={t()} from={newerFrom()} />}
      </Show>
      <p class="reply-by"><b>You</b></p>
      <Show when={inline()} fallback={<p class="reply-draft">{text()}</p>}>
        <textarea class="reply-field" data-next aria-label="Message" value={text()} rows={Math.min(12, text().split("\n").length + 2)}
          onInput={(e) => setDraft(props.store, action(), e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(); } }} />
      </Show>
      <div role="status" class="reply-status">
        <Show when={status()}>{(s) => <p data-bad={s().bad ? "" : undefined}>{s().text}</p>}</Show>
        <Show when={at() === "waiting" || at() === "sending" || at() === "elsewhere"}><span class="sr-only">{words.sending}</span></Show>
      </div>
      <div class="reply-foot">
        <Switch fallback={<>
          <Switch fallback={<Button size="sm" variant={main()} data-key="a" data-next={editing() ? undefined : ""} disabled={!canSend()} onClick={send}>{at() === "failed" ? "Try again" : words.send}</Button>}>
            <Match when={lost() || unread()}><Recover /></Match>
            <Match when={unnamed()}><OpenMain /></Match>
            <Match when={outdated()}><Show when={!inline()}><Edit main /></Show><Button size="sm" variant="ghost" disabled={!canSend()} onClick={send}>{words.anyway}</Button></Match>
          </Switch>
          <Show when={inline()} fallback={<><Show when={!outdated() || lost() || unread() || unnamed()}><Edit /></Show><Dismiss /></>}>
            <Button size="sm" variant="ghost" onClick={done}>Done</Button>
          </Show>
        </>}>
          <Match when={at() === "waiting"}>
            <span class="reply-sending" aria-hidden="true">Sending…</span>
            <Button size="sm" variant="outline" data-next onClick={() => { undoSend(id); focusNext(); }}>Undo</Button>
          </Match>
          <Match when={at() === "sending" || at() === "elsewhere"}><span class="reply-sending" aria-hidden="true">{words.sending}…</span></Match>
          <Match when={at() === "unconfirmed"}>
            <Show when={link()}><OpenMain /></Show>
            <Switch fallback={<Button size="sm" variant={link() ? "ghost" : "outline"} data-next={link() ? undefined : ""} disabled={!canSend()} onClick={send}>{words.again}</Button>}>
              <Match when={lost() || unread()}><Recover quiet={!!link()} /></Match>
              <Match when={unnamed()}>{null}</Match>
            </Switch>
            <Dismiss />
          </Match>
        </Switch>
        <Show when={inline()} fallback={
          <Show when={at() !== "unconfirmed" && (!unnamed() || lost() || unread()) && link()}>{(url) => <Button as="a" size="sm" variant="link" tone="quiet" class="reply-after" href={url()} target="_blank" rel="noopener noreferrer">Open in {reply().service}</Button>}</Show>
        }>
          <Show when={text() !== reply().text}><Button size="sm" variant="link" tone="quiet" class="reply-after" onClick={() => { setDraft(props.store, action(), null); focusNext(); }}>Restore draft</Button></Show>
        </Show>
      </div>
      <Show when={narrow() && editing()}><EditSheet title={title()} text={text()} limit={reply().limit} input={(next) => setDraft(props.store, action(), next)} original={reply().text} done={done} cancel={() => setEditing(false)} /></Show>
    </section>
  );

  function newerFrom() {
    const f = flow();
    return f?.at === "newer" ? f.from : undefined;
  }
}

// The message answered, the last one that isn't the member's, with what came
// after it and the earlier ones on request. After a refused send, every
// message after `from` too, the last one the card had shown.
function Messages(props: { store: Store; thread: ReplyThread; from: string | null | undefined }) {
  const [all, setAll] = createSignal(false);
  const messages = () => props.thread.messages;
  const earlier = () => {
    const theirs = messages().map((m) => m.mine).lastIndexOf(false);
    const answered = theirs < 0 ? messages().length - 1 : theirs;
    if (props.from === undefined) return answered;
    const known = messages().findIndex((m) => m.id !== null && m.id === props.from);
    return known < 0 ? 0 : Math.min(known + 1, answered);
  };
  const cut = () => props.thread.total > messages().length;
  return (
    <Show when={messages().length}>
      <Show when={earlier()}>
        <Button variant="link" size="sm" tone="quiet" class="reply-more" aria-expanded={all()} onClick={() => setAll(!all())}>
          {all() ? "Hide earlier messages" : `Show ${earlier()} earlier ${earlier() === 1 ? "message" : "messages"}`}
        </Button>
      </Show>
      <Show when={all() && cut()}><p class="reply-cut">The last {messages().length} of {props.thread.total} messages</p></Show>
      <For each={messages().slice(all() ? 0 : earlier())}>{(m) => <Said store={props.store} message={m} />}</For>
    </Show>
  );
}

function Said(props: { store: Store; message: ReplyThread["messages"][number] }) {
  const [open, setOpen] = createSignal(false);
  const [long, setLong] = createSignal(false);
  let body!: HTMLParagraphElement;
  onMount(() => {
    const measure = () => { if (!open()) setLong(body.scrollHeight > body.clientHeight + 1); };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    onCleanup(() => observer.disconnect());
  });
  const when = () => {
    const at = parseTime(props.message.at);
    if (!at) return "";
    const day = dayOf(at, props.store.timezone), today = todayOf(props.store);
    const time = props.store.clock(props.message.at);
    return day === today ? time : `${fmtDay(day, today)}, ${time}`;
  };
  return (
    <div class="reply-said" data-untrusted="true">
      <p class="reply-by"><b>{props.message.mine ? "You" : props.message.name}</b> <time>{when()}</time></p>
      <p class="reply-text" ref={body} data-open={open() ? "" : undefined}>{props.message.text}</p>
      <Show when={long()}>
        <Button variant="link" size="sm" tone="quiet" class="reply-more" aria-expanded={open()} onClick={() => setOpen(!open())}>{open() ? "Show less" : "Show more"}</Button>
      </Show>
    </div>
  );
}

// Editing on a phone, where the keyboard leaves no room for the card.
// Cancel puts back the text it opened with.
function EditSheet(props: { title: string; text: string; original: string; limit: number; input: (text: string) => void; done: () => void; cancel: () => void }) {
  const before = props.text;
  const cancel = () => { props.input(before); props.cancel(); };
  const bad = () => !props.text.trim() || [...props.text].length > props.limit;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) cancel(); }}>
      <DialogContent class="reply-sheet" sheet sheetAction="Done">
        <DialogTitle class="reply-title">{props.title}</DialogTitle>
        <form class="reply-form" onSubmit={(e) => { e.preventDefault(); if (!bad()) props.done(); }}>
          <textarea class="reply-field" aria-label="Message" value={props.text} onInput={(e) => props.input(e.currentTarget.value)} />
          <Show when={[...props.text].length > props.limit}><p class="reply-status" role="alert"><span data-bad="">Keep it under {props.limit} characters.</span></p></Show>
          <Show when={props.text !== props.original}><Button type="button" size="sm" variant="link" tone="quiet" class="reply-more" onClick={() => props.input(props.original)}>Restore draft</Button></Show>
          <button type="submit" hidden disabled={bad()} />
        </form>
      </DialogContent>
    </Dialog>
  );
}
