// A pane for an extension's widget: HTML from the sandbox, cleaned before
// it reaches the page. Nothing that loads a remote resource survives, so a
// widget cannot leak what it read through an image address.
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import DOMPurify from "dompurify";
import { useStore } from "../solid";
import type { WidgetProps } from "../screens/widgets";
import { hostFor } from "./host";
import { openExternal } from "../platform";
import { drawCharts, watchCharts, enhanceMenus, noteTarget } from "./enhance";
import { drawIcons } from "./icons";

const PURIFY = {
  FORBID_TAGS: ["img", "picture", "source", "video", "audio", "iframe", "object", "embed", "svg", "math", "link", "style", "form", "input", "textarea", "select"],
  FORBID_ATTR: ["style", "srcset", "src", "action", "formaction", "ping", "background", "poster"],
  ADD_ATTR: ["data-command", "data-note", "data-chart", "data-points", "data-icon", "data-icon-only", "data-collapse"],
  ALLOW_DATA_ATTR: false
};

export function sanitizeWidget(html: string) {
  return DOMPurify.sanitize(html, PURIFY) as string;
}

export function ExtensionWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const [html, setHtml] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const parts = () => props.config.kind.split(":");
  let generation = 0;
  createEffect(on([store, () => props.view().route, () => props.view().pageId, props.size], () => {
    const host = hostFor(props.store);
    const [, extensionId, kind] = parts();
    const n = ++generation;
    if (!host) return;
    host.render(extensionId, kind, props.view(), props.size()).then(
      (markup) => { if (n === generation) { setHtml(sanitizeWidget(markup)); setError(null); } },
      (e) => { if (n === generation) setError((e as Error).message); }
    );
  }));
  let body: HTMLDivElement | undefined;
  let unwatch = () => {};
  createEffect(on(html, () => {
    const root = body?.querySelector<HTMLElement>(".ext-html");
    unwatch();
    if (!root) return;
    drawCharts(root);
    drawIcons(root);
    enhanceMenus(root);
    unwatch = watchCharts(root);
  }));
  onCleanup(() => unwatch());

  function click(e: MouseEvent) {
    const target = e.target as HTMLElement;
    const page = noteTarget(target);
    if (page) {
      e.preventDefault();
      if (page.id) props.nav.go(`page/${page.id}`);
      return;
    }
    const command = target.closest("[data-command]");
    if (command) {
      e.preventDefault();
      const [, extensionId] = parts();
      hostFor(props.store)?.runCommand(extensionId, command.getAttribute("data-command")!).catch((err) => setError(err.message));
      return;
    }
    const link = target.closest("a");
    if (link) {
      e.preventDefault();
      if (/^https?:\/\//.test(link.href)) openExternal(link.href);
    }
  }
  const block = (e: Event) => e.preventDefault();
  return (
    <div ref={body} class="widget-body ext" onClick={click} onAuxClick={block} onDragStart={block}>
      <Show when={!error()} fallback={<div class="empty">{error()}</div>}>
        <div class="ext-html" innerHTML={html()} />
      </Show>
    </div>
  );
}
