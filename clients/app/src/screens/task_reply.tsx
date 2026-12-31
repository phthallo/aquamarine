// The drafted reply on the card of the task that its message was made into:
// Today's Now card and the task's own sheet. Loaded once a card has one.
import { createMemo, onCleanup, onMount, Show, untrack, type JSX } from "solid-js";
import type { Store } from "../store";
import type { AiAction, Task, TaskSource } from "../types";
import { attempt, notice } from "../notify";
import { quoteTitle, setShownReplies, shownReplies } from "../needs";
import { conversationOf } from "../reply_send";
import ReplyCard from "./reply_card";

export interface TaskReplyProps {
  store: Store;
  task: Task;
  // What the card says of the task, above its reply.
  before?: JSX.Element;
  // The task's own buttons, beside Send.
  after?: JSX.Element;
  typing?: (on: boolean) => void;
  // The reply went out and finished the task.
  finished?: () => void;
  // The card as it is without a reply.
  children?: JSX.Element;
}

export default function TaskReply(props: TaskReplyProps & { action: AiAction }) {
  return <Show when={props.action?.id} keyed>{(id) => (
    // Without the connection there is nothing of it to show here.
    <Show when={conversationOf(id)?.code !== "gone"} fallback={props.children}><Reply {...props} action={untrack(() => props.action)} /></Show>
  )}</Show>;
}

function Reply(props: TaskReplyProps & { action: AiAction }) {
  const { store, action } = props;
  // Kept while the card goes.
  const source = createMemo<TaskSource>((last) => props.task?.source ?? last, untrack(() => props.task.source!));
  // A sheet over the Now card takes the reply from it while it is open.
  const me = { id: action.id };
  onMount(() => setShownReplies((all) => [...all, me]));
  // Not while the card is taken down, which these would start again.
  onCleanup(() => queueMicrotask(() => {
    setShownReplies((all) => all.filter((r) => r !== me));
    if (store.ai.latest(action).result?.task) props.finished?.();
  }));
  // One object, as each read of `after` makes the buttons.
  const task = { get source() { return source(); }, get after() { return props.after; }, typing: (on: boolean) => props.typing?.(on) };
  const dismiss = (title: string) => void attempt(async () => {
    const decide = async (verb: "reject" | "reopen") => {
      const [failed] = await store.ai.bulk(`reply:${action.id}`, [action], verb);
      if (failed) throw new Error(failed.error);
    };
    await decide("reject");
    notice({ text: `Dismissed ${quoteTitle(title)}`, undo: { run: () => decide("reopen") } });
  });
  return (
    <Show when={shownReplies().filter((r) => r.id === me.id).pop() === me} fallback={props.children}>
      {props.before}
      <ReplyCard store={store} action={action} primary dismiss={dismiss} go={(route) => { location.hash = `#/${route}`; }} task={task} />
    </Show>
  );
}
