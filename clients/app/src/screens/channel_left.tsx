// "Since you left at 09:05": what agents did in a channel while the member was
// away, above the first message that is newer (docs/behaviour/ai/channels.md).
import { createUniqueId, For, Show } from "solid-js";
import { Button } from "~/ui/button";
import type { Left, LeftLine } from "../channels";
import { clockNow, fmtDay } from "../format";
import { useStore } from "../solid";
import type { Store } from "../store";
import { dayOf } from "../zone";
import "../styles/channel_left.css";

export function SinceYouLeft(props: { store: Store; left: Left; onThread: (id: string) => void }) {
  const store = useStore(props.store);
  const id = createUniqueId();
  const when = () => {
    const day = dayOf(new Date(props.left.at), store().timezone);
    const today = dayOf(new Date(clockNow()), store().timezone);
    return `${day === today ? "" : `${fmtDay(day, today)} `}at ${store().clock(props.left.at)}`;
  };
  const who = (line: LeftLine) => (line.member && line.user_id !== store().me?.user.id ? `${line.agent} for ${line.member}` : line.agent);
  return (
    <div class="channel-left" role="group" aria-labelledby={id}>
      <p id={id}>Since you left {when()}</p>
      <ul>
        <For each={props.left.lines}>{(line) => (
          <li data-kind={line.kind}>
            <Button variant="link" tone="quiet" size="sm" title={line.kind === "asked" ? `“${line.text}”` : undefined} onClick={() => props.onThread(line.thread)}>
              {/* The title can be an agent's words. */}
              <span>{who(line)} {line.kind === "asked" ? "asked a question" : <>{line.kind} “<bdi>{line.text}</bdi>”</>}</span>
            </Button>
          </li>
        )}</For>
      </ul>
      <Show when={props.left.more}><p>{props.left.more} more</p></Show>
    </div>
  );
}
