import { createEffect, createMemo, createSignal, createUniqueId, on, Show, Suspense } from "solid-js";
import { Button } from "~/ui/button";
import { Composer } from "~/ui/composer";
import { DropdownMenuItem } from "~/ui/dropdown-menu";
import { WidgetBody, WidgetEmpty } from "~/ui/widget";
import { draftOf } from "../ai_drafts";
import { hasContent, mergeContext, type Thread } from "../ai_session";
import { chatFocus, setChatFocus } from "../ask_mode";
import { motionOff } from "../eink";
import { followBottom } from "../follow_bottom";
import { keepFocus } from "../keep_focus";
import { askedFrom } from "../focus_return";
import { screenContext } from "../screen_context";
import { useStore } from "../solid";
import { ContextChips, useContextParts } from "./ai_bar";
import { Sealed, ThreadBody } from "./ai_answer";
import { sealedNotes, TextSent } from "./text_sent";
import { WidgetMenu, type WidgetProps } from "./widgets";

export function AiChatWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const thread = () => (store(), props.store.ai.find(props.store.ai.chatId));
  const [failed, setFailed] = createSignal(false);
  // New conversation was picked in the open menu, so the box gets the focus
  // as the menu closes.
  let restarted = false;

  function remember(conversation: string | undefined) {
    if (props.config.conversation === conversation) return;
    if (conversation) props.config.conversation = conversation;
    else delete props.config.conversation;
    props.tools.save();
  }

  async function load() {
    setFailed(false);
    const saved = props.config.conversation;
    try {
      if (saved && await props.store.ai.resumeChat(saved)) return;
    } catch {
      setFailed(true);
      return;
    }
    remember(undefined);
    props.store.ai.openInChat();
  }
  const missing = createMemo(() => store().aiEnabled && !thread());
  createEffect(on(missing, (now) => { if (now) void load(); }));

  // A conversation saved on another device stays saved until this one opens another.
  const conversation = createMemo(() => thread()?.runs.at(-1)?.conversation_id);
  createEffect(on(conversation, (id, before) => { if (id || (before && thread())) remember(id); }, { defer: !!props.config.conversation }));

  return (
    <Show when={store().aiEnabled} fallback={
      <WidgetBody><WidgetEmpty text="AI is off" action={<Button variant="link" size="sm" onClick={() => props.nav.go("settings/behaviour")}>Settings</Button>} /></WidgetBody>
    }>
      <WidgetMenu head={props.head} label="Conversation" onCloseAutoFocus={(e) => { if (restarted) { e.preventDefault(); setChatFocus(true); } restarted = false; }}>
        <DropdownMenuItem disabled={!thread()?.runs.length || !!thread()?.busy || !!thread()?.queued.length} onSelect={() => { props.store.ai.restart(thread()!.id); restarted = true; }}>New conversation</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => props.nav.go("settings/history")}>History</DropdownMenuItem>
      </WidgetMenu>
      <Show when={thread()?.id} keyed fallback={
        <WidgetBody class={failed() ? undefined : "ai-chat-loading"}><Show when={failed()} fallback={<WidgetEmpty text="Loading" />}>
          <WidgetEmpty text="Couldn't load the conversation" action={<Button variant="link" size="sm" onClick={() => void load()}>Try again</Button>} />
        </Show></WidgetBody>
      }>{(id) => <Chat {...props} id={id} />}</Show>
    </Show>
  );
}

function Chat(props: WidgetProps & { id: string }) {
  const store = useStore(props.store);
  // Read by handlers after the thread has closed too.
  let last: Thread = props.store.ai.find(props.id)!;
  const thread = () => (last = (store(), props.store.ai.find(props.id)) ?? last);
  const route = () => props.view().route;
  const context = createMemo(() => screenContext(route()));
  const parts = useContextParts();
  let input!: HTMLTextAreaElement;
  let list!: HTMLDivElement;
  // Without the text of an encrypted note that AiSession.allowed() leaves
  // out. A branch's own context is listed too: it goes with every message.
  const sealed = sealedNotes(props.store, () => !!thread().noteText);
  const sentContext = () => {
    const all = mergeContext(thread().context, context());
    if (!sealed()) return all;
    const { selection: _, days, ...rest } = all;
    const { selection } = context();
    return { ...rest, ...(selection && { selection }), ...(days && !thread().context?.days && { days }) };
  };
  const line = sealedNotes(props.store, () => !!context().selection && !parts.off().has("selection"));
  const sentId = createUniqueId();
  let said = false;

  const follow = followBottom(() => list);
  const asked = createMemo(() => thread().runs.length + thread().queued.length);
  // Only a message sent here comes in from the box, not a conversation that opens.
  let sending = false;
  createEffect(on(asked, () => {
    if (sending || thread().busy) follow.reveal(true);
    else follow.startAt(() => [...list.querySelectorAll<HTMLElement>(":scope > .ai-run")].at(-1));
    if (!sending) return;
    sending = false;
    if (motionOff()) return;
    [...list.querySelectorAll<HTMLElement>(":scope > :is(.ai-run, .ai-queued)")].at(-1)
      ?.animate?.([{ opacity: 0, transform: "translateY(16px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: "ease-out" });
  }));
  const lastRun = createMemo(() => thread().runs.at(-1));
  createEffect(on(lastRun, () => follow.reveal(), { defer: true }));
  createEffect(() => {
    if (!chatFocus()) return;
    // The workspace can draw a new widget twice, and only the second one stays.
    requestAnimationFrame(() => {
      if (!chatFocus() || !input.isConnected) return;
      setChatFocus(false);
      input.focus();
    });
  });

  // A chip's message leaves what is typed in the box.
  async function send(text: string, typed = false) {
    text = text.trim();
    if (!text) return false;
    sending = true;
    const sent = await props.store.ai.ask(text, context(), props.id, parts.off(), typed ? said : !!line());
    if (sent) parts.reset();
    if (!typed) input.focus();
    return sent;
  }
  const placeholder = () => {
    const t = thread();
    if (t.busy) return "Queue a message";
    if (!t.runs.length) return "Ask, or describe a change";
    return lastRun()!.status === "done" && lastRun()!.question ? "Or type an answer" : "Reply";
  };

  return (
    <WidgetBody class="ai-chat ai-convo" data-ai-ui role="group" aria-label="AI chat" tabIndex={-1} ref={(el: HTMLDivElement) => { keepFocus(el, () => input.focus()); }}>
      <div class="ai-thread" ref={(el) => { list = el; follow.watch(el); }} onScroll={follow.onScroll}>
        <Show when={hasContent(thread())}>
          <Suspense><Sealed store={props.store} thread={thread()} /></Suspense>
          <ThreadBody store={props.store} nav={props.nav} route={route} thread={thread()} said={!!line()} send={(text) => void send(text)} off={parts.off()} whole />
        </Show>
      </div>
      <TextSent id={sentId} shown={!!line()} />
      <Composer class="ai-ask" label="Ask AI" placeholder={placeholder()} busy={thread().busy} text={draftOf(props.id)} describedby={sentId} onStart={() => { said = !!line(); }} onSend={(text) => send(text, true)} onEscape={thread().runs.length ? undefined : askedFrom() ?? undefined} ref={(el) => { input = el; }}
        end={<Show when={thread().busy}><Button variant="ghost" size="sm" class="ai-stop" onClick={() => { props.store.ai.cancel(props.id); input.focus(); }}>Stop</Button></Show>} />
      <div class="ai-context">
        <ContextChips store={props.store} context={sentContext()} off={parts.off()} toggle={parts.toggle} />
      </div>
    </WidgetBody>
  );
}
