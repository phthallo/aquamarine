// A tab an extension adds: HTML from the sandbox, cleaned before it reaches
// the page, with forms and buttons turned into the view's actions. As with
// widgets, nothing that loads a remote resource survives the cleaning.
import { createEffect, createSignal, on, Show } from "solid-js";
import DOMPurify from "dompurify";
import { ChefHat, Users, BookOpen, Heart, Star, Box, type LucideProps } from "lucide-solid";
import type { Component } from "solid-js";
import { useStore, mountScreen } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "../screens/shell";
import { hostFor } from "./host";
import { openExternal } from "../platform";

const PURIFY = {
  FORBID_TAGS: ["img", "picture", "source", "video", "audio", "iframe", "object", "embed", "svg", "math", "link", "style", "meta", "base"],
  FORBID_ATTR: ["style", "srcset", "src", "action", "formaction", "ping", "background", "poster", "href"],
  ADD_ATTR: ["data-command", "data-action", "data-value", "data-go", "data-url"],
  ALLOW_DATA_ATTR: false
};

export const VIEW_ICONS: Record<string, Component<LucideProps>> = { "chef-hat": ChefHat, users: Users, book: BookOpen, heart: Heart, star: Star, box: Box };

// Links leave only through `data-url`, opened in the system browser, so a
// view can never navigate the app's own window.
export function sanitizeView(html: string) {
  return DOMPurify.sanitize(html, PURIFY) as string;
}

export function viewRoute(extensionId: string, viewId: string, path = "") {
  return `ext/${extensionId}/${viewId}${path ? `/${path}` : ""}`;
}

// Builds the screen for ext/<extension>/<view>/<path>.
export function extensionViewScreen(store: Store, nav: Nav, route: string): Screen {
  const [, extensionId = "", viewId = "", ...rest] = route.split("/");
  return mountScreen(() => <ExtensionView store={store} nav={nav} extensionId={extensionId} viewId={viewId} path={rest.join("/")} />, "page ext-view");
}

function fields(form: HTMLFormElement, submitter: HTMLElement | null) {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of new FormData(form, submitter instanceof HTMLButtonElement ? submitter : null)) {
    if (typeof value !== "string") continue;
    if (key.endsWith("[]")) ((out[key.slice(0, -2)] ||= []) as string[]).push(value);
    else out[key] = value;
  }
  return out;
}

function ExtensionView(props: { store: Store; nav: Nav; extensionId: string; viewId: string; path: string }) {
  const store = useStore(props.store);
  const [html, setHtml] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const host = () => hostFor(props.store);
  const entry = () => (store(), host()?.viewEntry(props.extensionId, props.viewId) || null);
  let generation = 0;

  function load() {
    const h = host();
    const n = ++generation;
    if (!h || !entry()) return;
    h.renderView(props.extensionId, props.viewId, props.path).then(
      (markup) => { if (n === generation) { setHtml(sanitizeView(markup)); setError(null); } },
      (e) => { if (n === generation) setError((e as Error).message); }
    );
  }
  // Renders when the extension starts and when its records change, not on
  // every sync.
  createEffect(on([() => !!entry(), () => store().extensionRecordsVersion], load));

  async function act(name: string, data: Record<string, unknown>) {
    const h = host();
    if (!h || busy()) return;
    setBusy(true);
    try {
      const next = await h.viewAction(props.extensionId, props.viewId, name, data, props.path);
      if (next !== props.path) props.nav.go(viewRoute(props.extensionId, props.viewId, next));
      else load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function click(e: MouseEvent) {
    const target = e.target as HTMLElement;
    const go = target.closest<HTMLElement>("[data-go]");
    if (go) {
      e.preventDefault();
      props.nav.go(viewRoute(props.extensionId, props.viewId, go.dataset.go || ""));
      return;
    }
    const url = target.closest<HTMLElement>("[data-url]");
    if (url) {
      e.preventDefault();
      if (/^https?:\/\//.test(url.dataset.url || "")) openExternal(url.dataset.url!);
      return;
    }
    const command = target.closest<HTMLElement>("[data-command]");
    if (command) {
      e.preventDefault();
      host()?.runCommand(props.extensionId, command.dataset.command!).catch((err) => setError(err.message));
      return;
    }
    const button = target.closest<HTMLButtonElement>("button[data-action]");
    // A submit button inside a form reaches the view through the submit event.
    if (button && !(button.type === "submit" && button.form)) {
      e.preventDefault();
      act(button.dataset.action!, { value: button.dataset.value ?? button.value });
    }
  }

  function change(e: Event) {
    const input = e.target as HTMLInputElement | HTMLSelectElement;
    if (!input.matches("input[data-action], select[data-action]")) return;
    const value = input instanceof HTMLInputElement && input.type === "checkbox" ? input.checked : input.value;
    act(input.dataset.action!, { value });
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    if (form.dataset.action) act(form.dataset.action, fields(form, e.submitter as HTMLElement | null));
  }

  const block = (e: Event) => e.preventDefault();
  return (
    <div class="ext-view-body" aria-busy={busy() ? "true" : undefined} onClick={click} onChange={change} onSubmit={submit} onAuxClick={block} onDragStart={block}>
      <Show when={error()}><div class="ext-error" role="alert">{error()}</div></Show>
      <Show when={entry()} fallback={<p class="empty">This tab's extension is not running. Turn it on in Settings → Extensions.</p>}>
        <Show when={html() !== null} fallback={<p class="empty">Loading</p>}>
          <div class="ext-html" innerHTML={html()!} />
        </Show>
      </Show>
    </div>
  );
}
