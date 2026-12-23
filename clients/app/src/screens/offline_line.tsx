import { createEffect, createSignal, on, onCleanup, onMount, type Accessor } from "solid-js";
import { CloudOff } from "lucide-solid";
import { standingWarning } from "../notify";

// How long the connection has to be gone, with the app on screen, before the
// phone's header says so. Shorter breaks are common on a phone and repair
// themselves.
const SAY_AFTER = 4000;

// Whether the offline line shows, and a way to show it at once when someone
// pressed a button that needs the connection.
export function offlineLine(offline: Accessor<boolean>) {
  const [shown, setShown] = createSignal(false);
  createEffect(() => {
    if (!offline()) return setShown(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A phone cuts a hidden app's connection, so the time starts over when
    // the app comes back.
    const wait = () => {
      clearTimeout(timer);
      if (document.hidden) setShown(false);
      else timer = setTimeout(() => setShown(true), SAY_AFTER);
    };
    wait();
    document.addEventListener("visibilitychange", wait);
    onCleanup(() => { clearTimeout(timer); document.removeEventListener("visibilitychange", wait); });
  });
  return { shown, show: () => { if (offline()) setShown(true); } };
}

// Warns while changes are held only in memory, until they are saved or sent.
// With a connection they are usually sent within a moment, so the warning
// waits first. Returns whether it shows.
export function riskWarning(atRisk: Accessor<boolean>, offline: Accessor<boolean>) {
  const [shown, setShown] = createSignal(false);
  createEffect(() => {
    if (!atRisk()) return setShown(false);
    if (offline()) return setShown(true);
    const timer = setTimeout(() => setShown(true), SAY_AFTER);
    onCleanup(() => clearTimeout(timer));
  });
  createEffect(() => {
    if (shown()) onCleanup(standingWarning("Some changes aren't saved on this device yet. Keep the app open until they sync."));
  });
  return shown;
}

export const changesWaiting = (n: number) => (n > 0 ? `, ${n} ${n === 1 ? "change" : "changes"} waiting` : "");

// The line under the phone header's title, in the longest words that fit
// beside the icon. Where none do, the word takes the title's place, or the
// icon where the word is too wide for that too (chrome.css). The shell's
// status element tells screen readers.
export function OfflineLine(props: { word: string; waiting: number }) {
  let line!: HTMLDivElement;
  let words!: HTMLSpanElement;
  const fit = () => {
    const { word, waiting: n } = props;
    line.classList.remove("alone", "icon");
    for (const text of [...(n > 0 ? [`${word}${changesWaiting(n)}`, `${word}, ${n} waiting`] : []), word]) {
      words.textContent = text;
      if (line.scrollWidth <= line.clientWidth) return;
    }
    line.classList.add("alone");
    // The line has a margin on each side that the word may use.
    if (line.scrollWidth > line.clientWidth + 4) line.classList.add("icon");
  };
  onMount(() => {
    const resized = new ResizeObserver(fit);
    resized.observe(line);
    onCleanup(() => resized.disconnect());
    createEffect(on(() => [props.word, props.waiting], fit));
  });
  return <div class="offline-line" ref={line}><CloudOff size="1em" aria-hidden="true" /><span ref={words} /></div>;
}
