// A pane for an extension's widget: HTML from the sandbox, cleaned, then
// shown in a sandboxed frame. Nothing that loads a remote resource
// survives, so a widget cannot leak what it read through an image address.
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import DOMPurify from "dompurify";
import { useStore } from "../solid";
import type { WidgetProps } from "../screens/widgets";
import { hostFor } from "./hosts";
import { openExtensionUrl } from "./open_url";
import { PAGE_ID, prepareHtml, suggestions } from "./enhance";
import { connectFrame, type Frame } from "./frame_host";
import { LoadState } from "../screens/load_state";
import { WidgetBody } from "~/ui/widget";

const PURIFY = {
  FORBID_TAGS: ["img", "picture", "source", "video", "audio", "iframe", "object", "embed", "svg", "math", "link", "style", "form", "input", "textarea", "select"],
  FORBID_ATTR: ["style", "srcset", "src", "action", "formaction", "ping", "background", "poster"],
  ADD_ATTR: ["data-command", "data-note", "data-chart", "data-points", "data-axis", "data-icon", "data-icon-only", "data-collapse", "data-date", "data-relative", "data-weekday"],
  ALLOW_DATA_ATTR: false
};

export function sanitizeWidget(html: string) {
  return DOMPurify.sanitize(html, PURIFY) as string;
}

export function ExtensionWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const [html, setHtml] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const parts = () => props.config.kind.split(":");
  let generation = 0;
  // A command run from the widget may change what it shows.
  const [commandsRun, setCommandsRun] = createSignal(0);
  createEffect(on([store, () => props.view().route, () => props.view().pageId, props.size, commandsRun], () => {
    const host = hostFor(props.store);
    const [, extensionId, kind] = parts();
    const n = ++generation;
    if (!host) return;
    host.render(extensionId, kind, props.view(), props.size()).then(
      (markup) => { if (n === generation) { setHtml(prepareHtml(sanitizeWidget(markup), props.store)); setError(null); } },
      (e) => { if (n === generation) setError((e as Error).message); }
    );
  }));

  let slot: HTMLDivElement | undefined;
  let frame: Frame | null = null;
  createEffect(on(html, (markup) => {
    const host = hostFor(props.store);
    if (markup === null || !host) return;
    if (!frame) {
      const card = !!slot?.closest(".card-body");
      frame = host.makeFrame(card ? "card" : "widget", () => host.styleOf(parts()[1]));
      frame.el.setAttribute("title", "Extension widget");
      connectFrame(frame, {
        note: (id) => { if (PAGE_ID.test(id)) props.nav.go(`page/${id}`); },
        url: (url) => openExtensionUrl(url),
        command: (name) => { hostFor(props.store)?.runCommand(parts()[1], name).then(() => setCommandsRun((n) => n + 1), (err) => setError(err.message)); },
        suggest: (kind, text, exclude, kinds) => suggestions(props.store, kind, text, exclude, kinds),
        height: (px) => { if (card && frame) frame.el.style.height = `${px}px`; }
      });
    }
    if (slot && frame.el.parentElement !== slot) slot.append(frame.el);
    frame.post({ t: "render", html: markup });
  }));
  onCleanup(() => frame?.destroy());

  return (
    <WidgetBody class="ext-frame-host">
      <Show when={error()}><LoadState error={error()} retry={() => setCommandsRun((n) => n + 1)} /></Show>
      <div ref={(el) => { slot = el; if (frame && frame.el.parentElement !== el) el.append(frame.el); }} class="ext-frame-slot" hidden={!!error()} />
    </WidgetBody>
  );
}
