import { createEffect, createMemo, createSignal, createResource, For, on, Show, Suspense } from "solid-js";
import { lazy } from "../lazy";
import { Check, Copy, ExternalLink, Globe } from "lucide-solid";
import type { Store } from "../store";
import { useStore } from "../solid";
import { PUBLICATION_DISPLAY, type Page, type PagePublication, type Publication, type PublicationCheckItem, type PublicationDisplay, type PublicationSettings } from "../types";
import { Popover, PopoverTrigger, PopoverContent } from "~/ui/popover";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { attempt, notice, undoNote, undoWindow } from "../notify";
import { fmtFullDate, fmtRelative, noteTitle, workspaceDate } from "../format";
import { ApiError } from "../api";
import { hostFor } from "../extensions/hosts";
import { properties } from "../markdown";
import { confirm } from "./confirm";
import { LoadState } from "./load_state";
import { publishedLinkers, shortList } from "./takedown";
import "../styles/later/publish.css";
// Kept out of the startup bundle.
const PublishKind = lazy(() => import("./publish_kind").then((m) => ({ default: m.PublishKind })));

const SHOW_LABELS: Record<keyof PublicationDisplay, string> = {
  author: "Author", edited: "Edited date", published: "Publish date", outline: "Contents",
  counts: "Word count", properties: "Properties", badge: "Aquamarine badge"
};

const DEFAULT_DISPLAY = Object.fromEntries(PUBLICATION_DISPLAY.map((k) => [k, k !== "properties"])) as PublicationDisplay;

const REASONS: Record<string, string> = {
  missing: "no such page", file: "file not included", archived: "archived", private: "not published",
  taken_down: "unpublished", expired: "expired", expires_first: "expires before this page",
  password: "needs a password", shown: "visible to readers", left_out: "live list, left out"
};

const EXPIRY = [["", "Never"], ["1", "1 day"], ["7", "7 days"], ["30", "30 days"]] as const;

type State = "none" | "live" | "stale" | "closed" | "expired" | "down" | "loading";

function liveState({ closed, stale }: PagePublication) {
  return closed ? "closed" : stale ? "stale" : "live";
}

function stateOf(page: Page, full: Publication | undefined, loading: boolean): State {
  const summary = page.publication;
  if (!summary) return "none";
  if (summary.live) return liveState(summary);
  if (loading) return "loading";
  if (full?.taken_down_at) return full.takedown_reason === "unpublished" ? "none" : "down";
  return full?.expires_at ? "expired" : "down";
}

const STATE_LABELS: Record<State, string> = {
  none: "Not published", live: "Published", stale: "Changes not published", closed: "Form closed", expired: "Expired", down: "Taken down", loading: "Loading"
};

// Asks first when published pages link here, since those links go grey.
export async function confirmUnpublish(store: Store, page: Page): Promise<{ confirmTakedown: boolean } | null> {
  const linkers = publishedLinkers(store, page);
  if (!linkers.length) return { confirmTakedown: false };
  const names = shortList(linkers.map((p) => `“${noteTitle(p)}”`));
  const again = isWebCopy(await withBody(store, page.id)) ? "" : " Publishing again puts it back at the same address.";
  const ok = await confirm(`Unpublish “${noteTitle(page)}”?`, {
    body: `Links to it from ${names} turn grey.${again}`, action: "Unpublish", danger: true
  });
  return ok ? { confirmTakedown: true } : null;
}

// Whether a note's text was read from a web page. The server won't publish
// one (`saved_from` in pages/publications.rs).
export function isWebCopy(page: Page | undefined) {
  const { untrusted, source } = properties(page?.body ?? "");
  return /^(true|yes)$/i.test(untrusted ?? "") && /^["']?https?:\/\//i.test(source ?? "");
}

// The notes list leaves bodies out, so a note that isn't open may lack one.
async function withBody(store: Store, id: string) {
  const page = store.pages.get(id);
  return page && page.body == null ? store.loadPage(id).catch(() => page) : page;
}

// Undo publishes again with the publication's kept settings, at the same
// address unless another page took it meanwhile. It was published with
// these links before, so it does not ask about them again. A republish
// snapshots the page as it is now, so there is no Undo when the published
// copy was behind the note: that would publish the newer text. A copy of a
// web page can't be published again, and a closed form either can't be or
// gets other fields. `shown` gets what Undo and Redo answer, for an open
// panel.
export async function unpublishWithUndo(store: Store, pageId: string, confirmTakedown: boolean, shown?: (p: Publication) => void) {
  const page = await withBody(store, pageId);
  const final = !!page?.publication?.stale || !!page?.publication?.closed || isWebCopy(page);
  const publication = await store.unpublish(pageId, confirmTakedown);
  if (final) notice({ text: "Unpublished" });
  else undoNote("Unpublished", async () => shown?.(await store.publish(pageId, {}, true)), async () => shown?.(await store.unpublish(pageId, confirmTakedown)), undoWindow());
  return publication;
}

export function copyPublicLink(store: Store, page: Page) {
  const link = page.publication && store.publicUrl(page.publication);
  if (!link) return Promise.resolve(false);
  return attempt(async () => { await navigator.clipboard.writeText(link); notice({ text: "Link copied" }); });
}

// The globe button in the page toolbar and the panel it opens. A dot on the
// button means the page changed since it was last published, or its form
// takes no answers. `register` hands out a way to open the panel from
// elsewhere.
export function PublishButton(props: { store: Store; page: Page; register?: (open: () => void) => void }) {
  const store = useStore(props.store);
  const page = () => store().pages.get(props.page.id) ?? props.page;
  const [open, setOpen] = createSignal(false);
  props.register?.(() => setOpen(true));
  const live = () => {
    const publication = page().publication;
    return publication?.live ? liveState(publication) : undefined;
  };
  return (
    <Popover open={open()} onOpenChange={setOpen} placement="bottom-end">
      <PopoverTrigger as={IconButton} size="sm" class="publish-trigger" label="Publish" title={live() ? STATE_LABELS[live()!] : "Publish"} pressed={!!live()}>
        <Globe size={16} />
        <Show when={live() === "stale" || live() === "closed"}><span class="dot" aria-hidden="true" /></Show>
      </PopoverTrigger>
      <PopoverContent class="publish-pop" trapFocus>
        <Show when={open()}><PublishPanel store={props.store} page={page()} /></Show>
      </PopoverContent>
    </Popover>
  );
}

function PublishPanel(props: { store: Store; page: Page }) {
  const store = useStore(props.store);
  const pageId = props.page.id;
  // A failed read is kept here: a resource that rejects would throw where
  // it is read and leave the panel blank.
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const failed = (e: unknown) => { setLoadError((e as Error)?.message || "Publishing could not be loaded."); return undefined; };
  const [full, { mutate, refetch }] = createResource(async () => {
    if (!props.page.publication) return undefined;
    try { return await props.store.api.publication(pageId); } catch (e) { return e instanceof ApiError && e.status === 404 ? undefined : failed(e); }
  });
  // Why the note can't be published. One already public can still be
  // unpublished.
  const [refused, setRefused] = createSignal<string | null>(null);
  const [check, { refetch: recheck }] = createResource(async () => {
    setRefused(null);
    try { return (await props.store.publicationCheck(pageId)).items; } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 422) return failed(e);
      setRefused(e.message);
      return undefined;
    }
  });
  // An extension's update changes the collections a form can add to, and the
  // fields a closed form would get.
  const registered = createMemo(() => hostFor(store())?.registered() ?? "");
  createEffect(on(registered, async () => {
    if (!props.page.publication) return;
    const now = await props.store.api.publication(pageId).catch(() => null);
    if (now) mutate((p) => p && { ...p, replacement_fields: now.replacement_fields ?? [] });
  }, { defer: true }));
  const reload = () => { setLoadError(null); refetch(); recheck(); };
  const state = () => stateOf(props.page, full(), full.loading);
  const published = () => ["live", "stale", "closed"].includes(state());

  // Before the first publish the settings wait here and go with it; once
  // live, each change is saved at once.
  const [draft, setDraft] = createSignal<PublicationSettings>({});
  const display = (): PublicationDisplay => ({ ...DEFAULT_DISPLAY, ...full()?.display, ...draft().display });
  const [password, setPassword] = createSignal("");
  const [changingPassword, setChangingPassword] = createSignal(false);
  const hasPassword = () => !!(full()?.password || draft().password);
  const [slug, setSlug] = createSignal<string>();
  const [domains] = createResource(async () => {
    try { return (await props.store.api.publishingDomains()).filter((d) => d.status === "verified"); } catch { return []; }
  });
  const domainId = () => draft().domain_id ?? full()?.domain_id ?? "";
  const savedSlug = () => draft().slug ?? full()?.slug ?? "";
  const hasCustomCss = () => String(store().preferences.custom_css ?? "").trim() !== "";
  const useCustomCss = () => draft().use_custom_css ?? full()?.use_custom_css ?? false;
  const kind = () => {
    const saved = full()?.kind;
    return draft().kind ?? (saved && saved !== "canvas" ? saved : "page");
  };
  const kindOptions = () => draft().options ?? full()?.options ?? {};
  const [busy, setBusy] = createSignal(false);

  async function saveSlug() {
    const wanted = slug()?.replace(/^-+|-+$/g, "");
    if (wanted === undefined || wanted === savedSlug()) return setSlug(undefined);
    if (wanted.length < 3) return notice({ kind: "failed", text: "Use at least 3 letters or numbers" });
    if (await change({ slug: wanted })) {
      setSlug(undefined);
      if (published()) notice({ text: "Address changed. The old one redirects here." });
    }
  }

  async function change(settings: PublicationSettings) {
    if (!published()) {
      setDraft((d) => ({ ...d, ...settings, display: { ...d.display, ...settings.display } }));
      return true;
    }
    return attempt(async () => mutate(await props.store.updatePublication(pageId, settings)));
  }

  function expiryFrom(days: string) {
    return days ? new Date(Date.now() + Number(days) * 86_400_000).toISOString() : "";
  }
  const expiresAt = () => draft().expires_at ?? full()?.expires_at ?? "";

  const blocking = () => (check() || []).filter((i) => i.blocking);

  async function publish() {
    setBusy(true);
    const settings = { ...draft(), ...(password() ? { password: password() } : {}) };
    const ok = await attempt(async () => {
      try {
        mutate(await props.store.publish(pageId, settings, blocking().length > 0));
      } catch (e) {
        // A link went private since the list was loaded.
        if (e instanceof ApiError && e.status === 409) { await recheck(); throw new ApiError(409, "Some links changed. Check the list and publish again."); }
        throw e;
      }
    });
    setBusy(false);
    if (ok) {
      setDraft({});
      setPassword("");
      setChangingPassword(false);
      recheck();
      notice({ text: "Published" });
    }
  }

  async function unpublish() {
    const options = await confirmUnpublish(props.store, props.page);
    if (!options) return;
    setBusy(true);
    if (await attempt(async () => mutate(await unpublishWithUndo(props.store, pageId, options.confirmTakedown, (p) => { mutate(p); recheck(); })))) recheck();
    setBusy(false);
  }

  async function setOrChangePassword() {
    if (!password()) return;
    if (await change({ password: password() })) {
      setPassword("");
      setChangingPassword(false);
      if (published()) notice({ text: "Password set" });
    }
  }

  const url = () => props.page.publication && props.store.publicUrl(props.page.publication);

  return (
    <div class="publish-panel">
     <Show when={!loadError()} fallback={<LoadState error={loadError()} retry={reload} />}>
      <div class="publish-state" data-state={state()}>
        <span class="dot" aria-hidden="true" />
        <strong>{STATE_LABELS[state()]}</strong>
        <Show when={props.page.publication?.published_at && state() !== "none"}>
          <span class="when">{state() === "live" ? "" : "Published "}{fmtRelative(props.page.publication!.published_at)}</span>
        </Show>
      </div>
      <Show when={published() && url()}>
        {(link) => (
          <div class="publish-url">
            <a href={link()} target="_blank" rel="noopener" title={link()}>{link().replace(/^https?:\/\//, "")}</a>
            <IconButton size="sm" label="Copy link" onClick={() => copyPublicLink(props.store, props.page)}><Copy size={16} /></IconButton>
            <a class="icon-btn" data-size="sm" href={link()} target="_blank" rel="noopener" aria-label="Open page" title="Open page"><ExternalLink size={16} /></a>
          </div>
        )}
      </Show>

      <Show when={refused()}><p class="publish-check" role="status">{refused()}</p></Show>
      <Show when={(check() || []).length}>
        <div class="publish-check" role="status">
          <p>Check before publishing:</p>
          <ul>
            <For each={check()}>{(item: PublicationCheckItem) => (
              <li data-blocking={item.blocking}>
                <span class="title">{item.kind === "live_list" ? item.title || "Live list" : item.kind === "properties" ? `Properties: ${item.title}` : item.kind === "embed" ? `![[${item.title}]]` : `[[${item.title}]]`}</span>
                <span class="reason">{item.reason === "missing" && props.store.attachments.find(item.title) ? "file, not published" : item.host ? `links to ${item.host}` : REASONS[item.reason] || item.reason}</span>
              </li>
            )}</For>
          </ul>
          <Show when={blocking().length}><p class="publish-check-note">Readers see links and embeds that won't work as grey text.</p></Show>
        </div>
      </Show>

      <Show when={props.page.kind !== "canvas"}>
        <Suspense><PublishKind api={props.store.api} kind={kind()} options={kindOptions()} replacements={draft().options ? undefined : full()?.replacement_fields} registered={registered()} change={change} /></Suspense>
      </Show>

      <fieldset class="publish-show">
        <legend>Show on page</legend>
        <div class="publish-pills">
          <For each={PUBLICATION_DISPLAY}>{(key) => (
            <button type="button" aria-pressed={display()[key]} title={key === "badge" ? "“Written with Aquamarine” in the corner of the page" : undefined} onClick={() => change({ display: { [key]: !display()[key] } })}>
              <Show when={display()[key]}><Check size={12} /></Show>
              {SHOW_LABELS[key]}
            </button>
          )}</For>
        </div>
        <Show when={hasCustomCss()}>
          <label class="check publish-css">
            <input type="checkbox" checked={useCustomCss()} onChange={async (e) => {
              const box = e.currentTarget;
              if (!(await change({ use_custom_css: box.checked }))) box.checked = useCustomCss();
            }} />
            Use my custom CSS
          </label>
        </Show>
      </fieldset>

      <fieldset class="publish-access">
        <legend>Access</legend>
        <Show when={domains()?.length}>
          <label for="publish-domain">Domain</label>
          <select id="publish-domain" onChange={async (e) => {
            const value = e.currentTarget.value;
            if (await change({ domain_id: value }) && published()) notice({ text: "Moved. The old address redirects here." });
          }}>
            <option value="" selected={!domainId()}>Main address</option>
            <For each={domains()}>{(d) => <option value={d.id} selected={d.id === domainId()}>{d.host}</option>}</For>
          </select>
        </Show>
        <label for="publish-slug">Address</label>
        <div class="publish-row publish-slug">
          <span aria-hidden="true">{domainId() ? "/" : "/p/"}</span>
          <input id="publish-slug" type="text" maxLength={80} spellcheck={false} autocapitalize="off"
            placeholder="From the title" value={slug() ?? savedSlug()}
            onInput={(e) => setSlug(e.currentTarget.value.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-"))}
            onBlur={saveSlug}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); saveSlug(); }
              if (e.key === "Escape" && slug() !== undefined) { e.preventDefault(); e.stopPropagation(); setSlug(undefined); }
            }} />
        </div>
        <label for="publish-password">Password</label>
        <div class="publish-row">
          <Show when={hasPassword() && !changingPassword()} fallback={
            <>
              <input id="publish-password" type="password" autocomplete="new-password" minLength={4}
                placeholder={hasPassword() ? "New password" : "None"}
                value={password()} onInput={(e) => setPassword(e.currentTarget.value)}
                ref={(el) => { if (changingPassword()) queueMicrotask(() => el.focus()); }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") { e.preventDefault(); setOrChangePassword(); }
                  if (e.key === "Escape" && changingPassword()) { e.preventDefault(); e.stopPropagation(); setPassword(""); setChangingPassword(false); }
                }} />
              <Show when={changingPassword()}>
                <Button size="sm" variant="outline" onClick={() => { setPassword(""); setChangingPassword(false); }}>Cancel</Button>
              </Show>
              <Show when={published() && password()}>
                <Button size="sm" variant="outline" onClick={setOrChangePassword}>Set</Button>
              </Show>
            </>
          }>
            <span class="publish-set">Set</span>
            <Button size="sm" variant="ghost" onClick={() => setChangingPassword(true)}>Change</Button>
            <Button size="sm" variant="ghost" onClick={() => { setPassword(""); change({ password: "" }); }}>Remove</Button>
          </Show>
        </div>
        <label for="publish-expiry">Expires</label>
        <select id="publish-expiry" onChange={(e) => change({ expires_at: expiryFrom(e.currentTarget.value) })}>
          <Show when={expiresAt()}>
            <option value="keep" selected disabled>{fmtFullDate(workspaceDate(expiresAt()))}, {props.store.clock(expiresAt())}</option>
          </Show>
          <For each={EXPIRY}>{([days, label]) => <option value={days} selected={!expiresAt() && days === ""}>{label}</option>}</For>
        </select>
      </fieldset>

      <div class="publish-actions">
        <Show when={published()}>
          <Button size="sm" variant="ghost" disabled={busy()} onClick={unpublish}>Unpublish</Button>
        </Show>
        <Button size="sm" variant={state() === "live" ? "outline" : "default"} disabled={busy() || check.loading || full.loading || !!refused()} onClick={publish}>
          {blocking().length ? "Publish anyway" : state() === "none" ? "Publish" : "Republish"}
        </Button>
      </div>
     </Show>
    </div>
  );
}
