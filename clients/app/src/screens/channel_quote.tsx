// Selected words of an agent's message get a button that quotes them in the box of its
// thread, in the bar that a note shows over a selection.
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { Reply } from "lucide-solid";
import { IconButton } from "~/ui/icon-button";
import { COARSE, useMedia } from "~/ui/responsive";

// The most characters that the server takes.
const MAX_QUOTE = 300;
const BAR = 44;

export function QuoteBar(props: { log: () => HTMLElement; onQuote: (message: string, text: string) => void }) {
  const [at, setAt] = createSignal<{ top: number; left: number; message: string; text: string } | null>(null);
  const coarse = useMedia(COARSE);
  const read = () => {
    const sel = document.getSelection(), log = props.log();
    if (!sel?.rangeCount || sel.isCollapsed) return setAt(null);
    const range = sel.getRangeAt(0);
    const words = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest(".message-text, .ask, .channel-card");
    const from = words(range.startContainer), to = words(range.endContainer);
    const message = from?.closest<HTMLElement>("[data-message][data-agent]");
    // A paragraph chosen with three clicks ends at the start of what follows it.
    if (!message || !log.contains(message) || (to?.closest("[data-message]") !== message && range.endOffset)) return setAt(null);
    const all = [...sel.toString().replace(/\s+/g, " ").trim()];
    const box = range.getClientRects()[0], view = log.getBoundingClientRect();
    if (!all.length || !box || box.bottom < view.top || box.top > view.bottom) return setAt(null);
    const end = range.getBoundingClientRect().bottom;
    // Under the words on touch, where the system's own menu is over them.
    const top = coarse() ? Math.min(end + 16, innerHeight - BAR - 8) : box.top - BAR < 8 ? box.bottom + 8 : box.top - BAR;
    setAt({ top, left: Math.max(8, Math.min(box.left, innerWidth - BAR - 8)), message: message.dataset.message!, text: all.length > MAX_QUOTE ? `${all.slice(0, MAX_QUOTE - 1).join("").trimEnd()}…` : all.join("") });
  };
  onMount(() => {
    let settle = 0;
    const changed = () => { clearTimeout(settle); settle = window.setTimeout(read, 150); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !at()) return;
      e.preventDefault();
      e.stopPropagation();
      document.getSelection()?.removeAllRanges();
      setAt(null);
    };
    const log = props.log();
    document.addEventListener("selectionchange", changed);
    document.addEventListener("keydown", key, true);
    log.addEventListener("scroll", changed, { passive: true });
    onCleanup(() => {
      clearTimeout(settle);
      document.removeEventListener("selectionchange", changed);
      document.removeEventListener("keydown", key, true);
      log.removeEventListener("scroll", changed);
    });
  });
  return (
    <Show when={at()}>{(at) => (
      <Portal>
        <div class="format-menu" role="toolbar" aria-label="Selected words" style={{ top: `${at().top}px`, left: `${at().left}px` }} onMouseDown={(e) => e.preventDefault()}>
          <IconButton label="Reply" size={coarse() ? "touch" : "md"} onClick={() => {
            const { message, text } = at();
            document.getSelection()?.removeAllRanges();
            setAt(null);
            props.onQuote(message, text);
          }}><Reply size={16} aria-hidden="true" /></IconButton>
        </div>
      </Portal>
    )}</Show>
  );
}
