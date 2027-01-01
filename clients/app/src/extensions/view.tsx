// A tab an extension adds: HTML from the sandbox, cleaned, then shown in a
// sandboxed frame whose forms and buttons come back as the view's actions.
// As with widgets, nothing that loads a remote resource survives the
// cleaning.
import { kept } from "../kept";
import { createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, onMount, Show, Suspense } from "solid-js";
import { lazy } from "../lazy";
import DOMPurify from "dompurify";
import { useStore, mountScreen } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "../screens/shell";
import { hostFor, type ViewToast } from "./host";
import { ARRIVING_MS } from "./hosts";
import { extensionSettingsRoute, frameRecordMenus } from "./menu";
import { openExtensionUrl } from "./open_url";
import { confirm } from "../screens/confirm";
import { inAi } from "../keys";
import { attempt, notice, undoNote } from "../notify";
import { HISTORY_REF, PAGE_ID, fillHostParts, prepareHtml, suggestions } from "./enhance";
import { connectFrame, type Frame, type FrameAct } from "./frame_host";
import { useTileSize } from "../ui/responsive";
import { openRecord } from "../screens/open_reference";
import { ExtensionProposals } from "../screens/ai_inline";
import { extensionOf, kindSummary } from "../ai_session";
import { signalPer } from "../signal_per";
import { createPlace, FRAME } from "../one_place";
import { FRAME_POINTED } from "../point_context";
import { setPlaced } from "./placed";
import { slotsOf, suggestedRows, type FrameSlot, type Row } from "./suggest";
import { tagRoute, viewRoute } from "../screens/routes";
import { CollectionActions, collectionPanel, CollectionTabs, hasHighlights, HIGHLIGHTS_TAB, listedViews, listTabId, listTabs, underTabs } from "../screens/collection_tabs";
import { OpenView, openFromTab, stayHere, type Pick, type RowSlot } from "../views/generic/view_tabs";
import { COLLECTIONS } from "../screens/nav";
import { parseExtRoute } from "../ext_routes";
import { screenUrl } from "../app_links";
import { replaceHash } from "../history_nav";
import { isOwn, keptViews } from "./kept_views";
import { MERGE_ICON, mergeable, mergeOff, mergeWith } from "../merge_menu";
import { keysFor, tagName } from "../collection_keys";
import type { AiAction } from "../types";
import { handwritingOn } from "../ink/setting";
import type { MouseTool } from "../ink/surface";
import type { FrameInkLink } from "./frame_ink";
import { IconButton } from "~/ui/icon-button";
import { Eraser, PenTool, Undo2 } from "lucide-solid";
import { Button } from "~/ui/button";
import { bulkWithUndo } from "~/ui/proposal-item";
import { decideWithUndo } from "~/ui/proposal-row";
import type { IndexEntry } from "./manifest";
import "../styles/missing_extension.css";

const HighlightsTab = lazy(() => import("../pdf/highlights_tab"));

// How long the list of suggestions above a view waits to hear which of them
// the view shows among its entries.
const PLACING_MS = 2000;

// What the search field of a `ui.list` sends.
const LIST_SEARCH = /^list:[^:]+:search$/;

// Attributes the frame reads as names, paths or text, never as a URL.
// DOMPurify drops an allowed attribute whose value looks like a URL with an
// unknown scheme, which took "list:books:more" and a question with a colon.
const DATA_ATTR = [
  "data-command", "data-export", "data-action", "data-value", "data-go", "data-note", "data-key",
  "data-confirm", "data-confirm-body", "data-confirm-label", "data-confirm-danger", "data-picker", "data-kinds", "data-reorder", "data-chart", "data-points", "data-axis",
  "data-icon", "data-icon-only", "data-collapse", "data-mentions", "data-history", "data-marks", "data-marks-kind", "data-empty", "data-note-action", "data-note-action-label", "data-image", "data-image-size", "data-alt", "data-image-input", "data-image-original", "data-ref", "data-tag",
  "data-record", "data-ask", "data-guard", "data-save", "data-autosave", "data-refresh", "data-date", "data-relative", "data-weekday", "data-ink-key",
  "data-suggestions", "data-app-part", "data-entry", "data-entry-date", "data-group", "data-results"
];
const PURIFY = {
  FORBID_TAGS: ["img", "picture", "source", "video", "audio", "iframe", "object", "embed", "svg", "math", "link", "style", "meta", "base"],
  FORBID_ATTR: ["style", "srcset", "src", "action", "formaction", "ping", "background", "poster", "href"],
  ADD_ATTR: [...DATA_ATTR, "data-url"],
  ADD_URI_SAFE_ATTR: DATA_ATTR,
  ALLOW_DATA_ATTR: false
};

// Links leave only through `data-url`, opened in the system browser, so a
// view can never navigate the app's own window.
export function sanitizeView(html: string) {
  return DOMPurify.sanitize(html, PURIFY) as string;
}

// A view action's toast as the app's notice. An Undo from `ui.undo` joins
// the app's Undo list, so Ctrl+Z reaches it, until `closed`: its action runs
// in the view's frame. `run` answers true once the action went through.
export function viewNotice(t: ViewToast, run: (() => Promise<unknown>) | null, closed: Promise<void>) {
  const kind = t.failed ? "failed" : "done";
  if (!t.undo || !run) return notice({ kind, text: t.text });
  if (!t.failed && t.undo.label === "Undo") {
    return notice({ text: t.text, undo: { run: async () => { if ((await run()) !== true) throw new Error("Not undone. Try again."); }, until: closed } });
  }
  return notice({ kind, text: t.text, action: { label: t.undo.label, run: () => void run() } });
}

// Builds the screen for an extension's view (ext_routes.ts). Which view a
// route's second part names is read again when the extension's views become
// known, such as once it starts on a new device.
// `saved`: the saved view open at the start in a pane, which has no address and
// hears of each change through `onSaved`.
export interface CollectionPane { saved?: string | undefined; onSaved?: (id: string | null) => void }
export function extensionViewScreen(store: Store, nav: Nav, route: string, main = false, pane: CollectionPane = {}): Screen {
  const [shown, setShown] = createSignal(route);
  const [saved, setSaved] = createSignal(pane.saved ?? null);
  const openSaved = (id: string | null) => {
    if (id === saved()) return;
    setSaved(id);
    pane.onSaved?.(id);
  };
  let painted!: () => void;
  const ready = new Promise<void>((resolve) => { painted = resolve; });
  let at = parseExtRoute(route);
  const screen = mountScreen(() => {
    const live = useStore(store);
    // Equal while nothing changed, so a sync doesn't render the view again.
    const read = createMemo(() => (live(), parseExtRoute(shown())), undefined, {
      equals: (a, b) => a.extensionId === b.extensionId && a.viewId === b.viewId && a.path === b.path
    });
    createEffect(() => { at = read(); });
    return <ExtensionView store={store} nav={nav} extensionId={read().extensionId} viewId={read().viewId} path={read().path} main={main} setPath={(path) => setShown(viewRoute(at.extensionId, at.viewId, path))} saved={saved()} setSaved={openSaved} onPainted={painted} />;
  }, "page ext-view");
  // Another path of the same view renders into the same frame, so the old
  // content stays until the new one replaces it.
  const show = (next: string) => {
    if (!next.startsWith("ext/")) return false;
    const { extensionId, viewId } = parseExtRoute(next);
    if (extensionId !== at.extensionId || viewId !== at.viewId) return false;
    setShown(next);
    return true;
  };
  return { ...screen, show, ready };
}

function typing(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

// `onPainted` runs once the view has something to show: the frame's first
// drawn render or an error.
function ExtensionView(props: { store: Store; nav: Nav; extensionId: string; viewId: string; path: string; main: boolean; setPath: (path: string) => void; saved: string | null; setSaved: (id: string | null) => void; onPainted?: () => void }) {
  const store = useStore(props.store);
  const [html, setHtml] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const host = () => hostFor(props.store);
  const entry = () => (store(), host()?.viewEntry(props.extensionId, props.viewId) || null);
  // On a new device the host starts after the first screen, then installs
  // and turns on what is on elsewhere: until then the tab says Loading,
  // not that its extension is off.
  const [waited, setWaited] = createSignal(false);
  const waiting = setTimeout(() => setWaited(true), ARRIVING_MS);
  onCleanup(() => clearTimeout(waiting));
  const arriving = () => (store(), !waited() && (!host() || host()!.arriving(props.extensionId)));
  // A render keeps only the text of the field in use, so while a form has
  // unsaved changes a move of the records waits here, and then until focus
  // has left the form: a new field also has no Ctrl+Z for deleted text.
  let unsaved = false;
  let inForm = false;
  // A form that was sent waits for its answer: another render would give its
  // Save back before that.
  let sending = 0;
  const formWaits = () => unsaved || inForm || sending > 0;
  let recordsMoved = false;
  // The frame dropped the last render, so the next one is posted even when
  // its HTML is the same.
  let undrawn = false;
  // The frame's actions that haven't ended, with those that wait for a confirm.
  let acting = 0;
  // The last load that leaves an action's or command's error on the screen.
  let keeps = 0;
  let generation = 0;
  const fail = (message: string) => { setError(message); keeps = generation; };
  let shown = 0;
  let shownPath: string | null = null;
  let body: HTMLDivElement | undefined;
  let slot: HTMLDivElement | undefined;
  const size = useTileSize(() => body);

  // On Highlights, which the app draws, the frame keeps the list behind it
  // for its other tabs and their counts.
  const highlights = () => hasHighlights(props.extensionId) && props.path === HIGHLIGHTS_TAB;
  const framePath = () => (highlights() ? "" : props.path);

  // A render for the path still on screen shows even when a newer one has
  // started since: records that keep changing would otherwise hold back
  // every render, and the old path's content stays after a tab click.
  // `waits` answers whether the render must not replace the page any more.
  function load(waits = () => false) {
    recordsMoved = false;
    const h = host();
    const n = ++generation;
    const path = framePath();
    if (!h || !entry() || !h.viewCopy(props.extensionId, props.viewId)) return;
    const current = () => n > shown && (n === generation || path === framePath());
    if (path !== shownPath) {
      const kept = h.keptRender(props.extensionId, props.viewId, path);
      if (kept != null) setHtml(kept);
    }
    h.renderView(props.extensionId, props.viewId, path, size()).then(
      (markup) => fillHostParts(prepareHtml(sanitizeView(markup), props.store), props.store, props.extensionId),
    ).then(
      (markup) => {
        if (!current()) return;
        if (waits()) { recordsMoved = true; return; }
        shown = n;
        shownPath = path;
        setHtml(markup);
        if (undrawn || (owed !== null && n > owed)) post(markup, listed());
        if (n > keeps) setError(null);
        h.keepRender(props.extensionId, props.viewId, path, markup);
      },
      (e) => {
        if (n !== generation) return;
        if (waits()) recordsMoved = true;
        else { setError((e as Error).message); keeps = 0; }
      }
    );
  }
  // Draws what the frame dropped. That is no answer to a failed action, so the
  // action's error stays.
  function loadDropped() {
    const kept = undrawn && keeps;
    load(formWaits);
    if (kept) keeps = generation;
  }
  // Renders once the running extension has registered this view, again when
  // an update swaps in its new version, when its records change and when its pane changes
  // size class, not on every sync. Until then the tab keeps what it drew.
  // Memos, as `on` reruns whenever an accessor's sources change, and these read store().
  const started = createMemo(() => (entry() ? host()?.viewCopy(props.extensionId, props.viewId) ?? null : null));
  const recordsVersion = createMemo(() => store().extensionRecordsVersion);
  createEffect(on([started, size, framePath, recordsVersion], (now, before) => {
    const sameView = before?.slice(0, 3).every((v, i) => v === now[i]);
    if (sameView && (unsaved || sending || (recordsMoved && inForm))) recordsMoved = true;
    // What an action wrote is part of its answer, which always shows.
    else load(sameView && !busy() ? () => unsaved || sending > 0 : undefined);
  }));
  // A render that failed offline is tried again once the server answers.
  const reachable = createMemo(() => !store().offline);
  createEffect(on(reachable, (up) => { if (up && error()) load(); }, { defer: true }));
  const own = () => isOwn(props.extensionId);
  const missing = createMemo(() => !entry() && !arriving() && !!host() && !own() && !host()!.installed.has(props.extensionId));
  const indexToRead = createMemo(() => (store(), missing() && reachable() ? host()!.indexUrl : null));
  createEffect(() => { if (indexToRead()) void host()!.learnNames(); });
  const missingName = () => (store(), host()?.missingName(props.extensionId));
  createEffect(() => { if (error()) props.onPainted?.(); });

  // The list of a view that a `listing` names has the tabs of Collections
  // above it. They go away once the frame has drawn a record
  // or a form, and come back once it has drawn the list, so nothing moves
  // before the page changes.
  const listed = createMemo(() => {
    const at = entry();
    return at ? listedViews(props.store).find((v) => v.extensionId === at.extensionId && v.id === at.id) ?? null : null;
  }, null, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  let posted = { path: framePath(), tabs: listTabs("", "") };
  const [drawn, setDrawn] = createSignal(posted);
  // The tabs of the list last drawn. A record, a form and an empty list have
  // none, and counts read before don't hold there.
  const ownTabs = createMemo<ReturnType<typeof listTabs>>((before) => (drawn().tabs.length || !drawn().path ? drawn().tabs : before.map((t) => ({ ...t, count: "" }))), [], { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const pathShown = () => (error() || highlights() ? props.path : drawn().path);
  const isList = (path: string) => !path || highlights() || ownTabs().some((t) => t.path === path);
  const tabbed = () => (props.saved || isList(pathShown()) ? listed() : null);
  const tabsId = props.main ? "collection" : `collection-${createUniqueId()}`;
  const [rowSlot, setRowSlot] = createSignal<RowSlot>();
  const chosenTab = () => props.saved ?? listTabId(pathShown());
  const pickTab = (path: string, how: Pick) => {
    if (!props.main) {
      props.setSaved(null);
      props.setPath(path);
    } else if (how.replace) openFromTab(props.nav, viewRoute(props.extensionId, props.viewId, path), how);
    else {
      stayHere();
      if (path !== props.path) goTo(path);
    }
  };
  // Off since before this screen opened. Its views aren't known then, so a view
  // not named after the extension reads as the first part of the path.
  const listedOff = createMemo(() => {
    if (entry() || arriving()) return undefined;
    return Object.entries(host()?.installed.get(props.extensionId)?.manifest.collections ?? {})
      .flatMap(([key, c]) => (c.listing && [props.viewId, props.path.split("/")[0]].includes(c.listing.view) ? [[key, c.listing] as const] : []))[0];
  }, undefined, { equals: (a, b) => a?.[1] === b?.[1] });
  // Turned off or uninstalled, here or on another device, while on screen.
  const opened = props.store.generation;
  let wasListed = false;
  createEffect(() => {
    store();
    if (listed()) wasListed = true;
    else if (props.main && wasListed && !props.store.stale(opened) && !keptViews(props.store).some((v) => v.extensionId === props.extensionId)) replaceHash(COLLECTIONS.route);
  });

  // The view's paths this tab went through, newest last. Going to the path
  // before is a step back in history, so Back after Save or a back link does
  // not return to the form or the record just left. Each step marks the
  // history entry it arrived on, and only a step still on that entry goes
  // back. A path an action leads to replaces the current entry.
  type Step = { path: string; mark: string | null };
  let trail: Step[] = [{ path: props.path, mark: null }];
  let marks = 0;
  const here = (path: string) => location.hash === `#/${viewRoute(props.extensionId, props.viewId, path)}`;
  const markEntry = (step: Step) => {
    if (!here(step.path)) return;
    step.mark = `${props.extensionId}/${props.viewId}#${++marks}`;
    history.replaceState({ ...(history.state ?? {}), extStep: step.mark }, "");
  };
  onMount(() => {
    markEntry(trail[0]);
    const first = props.main && host()?.takeFirst(props.extensionId);
    if (first && !props.path) goTo(`ext/${first}`, { replace: true });
  });
  createEffect(on(() => props.path, (path) => {
    const top = trail[trail.length - 1];
    const before = trail[trail.length - 2];
    if (top.path === path && top.mark === null) markEntry(top);
    else if (before?.path === path && history.state?.extStep === before.mark) trail.pop();
    else { trail = [{ path, mark: null }]; markEntry(trail[0]); }
  }, { defer: true }));
  function goTo(path: string, { replace = false } = {}) {
    const top = trail[trail.length - 1];
    const before = trail[trail.length - 2];
    if (before?.path === path && top.mark && history.state?.extStep === top.mark) { history.back(); return; }
    // One within another extension, or around it, is a whole route.
    const route = path.startsWith("ext/") ? path : viewRoute(props.extensionId, props.viewId, path);
    if (replace) {
      trail[trail.length - 1] = { path, mark: null };
      // Not location.replace: where Back and Forward show, history_nav keeps
      // the entry's place through replaceState.
      history.replaceState(null, "", screenUrl(route));
      dispatchEvent(new HashChangeEvent("hashchange"));
    } else {
      trail.push({ path, mark: null });
      props.nav.go(route);
    }
  }

  // The record on screen was merged into another one, here or by someone else.
  // A form with unsaved words stays, and its Save says so.
  createEffect(() => {
    store();
    const { path } = props, to = path.split("/").map(kept).join("/");
    if (to === path || formWaits()) return;
    if (props.main) goTo(to, { replace: true });
    else props.setPath(to);
  });

  let frame: Frame | null = null;
  // The changes that the page itself has buttons for: its rows, and a goal's
  // next step.
  const [frameEl, setFrameEl] = createSignal<HTMLElement>();
  const [rows, setRows] = createSignal<readonly string[]>([]);
  const [step, setStep] = createSignal<string>();
  createPlace(FRAME, frameEl, () => [...rows(), ...(step() ? [step()!] : [])], (id) => {
    frame?.el.scrollIntoView?.({ block: "nearest" });
    showRow(id);
  });
  let link: ReturnType<typeof connectFrame> | null = null;
  function ensureFrame(h: NonNullable<ReturnType<typeof host>>) {
    if (!frame) {
      frame = h.makeFrame("view", () => h.styleOf(props.extensionId));
      frame.el.setAttribute("title", entry()?.name || "Extension");
      setFrameEl(frame.el);
      link = connectFrame(frame, {
        go: (path, ask, replace) => {
          const yes = ask ? confirm(ask.title, { action: ask.label ?? undefined, danger: ask.danger }) : Promise.resolve(true);
          yes.then((ok) => { if (ok) goTo(path, { replace }); });
        },
        note: (id) => { if (PAGE_ID.test(id)) props.nav.go(`page/${id}`); },
        url: (url) => openExtensionUrl(url),
        command: (name) => { host()?.runCommand(props.extensionId, name).catch((err) => fail(err.message)); },
        export: (collection) => void attempt(async () => (await import("../exports")).exportRecords(props.store, props.extensionId, collection)),
        act: (action, data, ask, sent) => {
          const yes = ask ? confirm(ask.title, { body: ask.body ?? undefined, action: ask.label ?? undefined, danger: ask.danger }) : Promise.resolve(true);
          // A finished action renders the view again; anything else hands
          // the frame its submit button back, with why a form's save failed.
          acting++;
          if (sent.form) sending++;
          yes.then((ok) => (ok ? act(action, data, sent) : false)).then((done) => {
            acting--;
            if (sent.form) sending--;
            if (done !== true) frame?.post({ t: "idle", n: sent.n, ...(typeof done === "string" ? { error: done } : {}) });
            // A render that waited for this answer.
            if (recordsMoved && !formWaits()) loadDropped();
          });
        },
        suggest: (kind, text, exclude, kinds) => suggestions(props.store, kind, text, exclude, kinds),
        ref: (extensionId, recordId) => {
          // A frame can send any ref, so History opens only for the view's own records.
          const history = `${extensionId}/${recordId}`.startsWith(HISTORY_REF) ? recordId.slice(HISTORY_REF.length - "aquamarine/".length) : null;
          if (history == null) return openRecord(props.store, props.nav, extensionId, recordId);
          void host()?.ownsRecord(props.extensionId, history).then((own) => { if (own) props.nav.go(`activity/record/${history}`); });
        },
        tag: (name) => props.nav.go(tagRoute(tagName(name))),
        // The frame stands for the record under the pointer in it, for Ctrl+J.
        point: (ref, label) => {
          if (!frame) return;
          const el = frame.el;
          if (!ref) { delete el.dataset.ref; delete el.dataset.refLabel; delete el.dataset.refKind; return; }
          el.dataset.ref = `record:${props.extensionId}/${ref}`;
          el.dataset.refLabel = label;
          el.dataset.refKind = entry()?.name || "Record";
          el.dispatchEvent(new Event(FRAME_POINTED, { bubbles: true }));
        },
        ask: (ref, label) => props.store.ai.askAbout(`record:${props.extensionId}/${ref}`, label, entry()?.name),
        // The app's right-click menu, opened on the frame as the record it now stands for.
        menu: (ref, label, x, y, items, pick) => {
          if (!frame) return;
          const el = frame.el;
          frameRecordMenus.set(el, { items, pick });
          el.dataset.ref = `record:${props.extensionId}/${ref}`;
          el.dataset.refLabel = label;
          el.dataset.refKind = entry()?.name || "Record";
          const box = el.getBoundingClientRect();
          const clientX = Math.min(Math.max(box.left + x, box.left), box.right);
          const clientY = Math.min(Math.max(box.top + y, box.top), box.bottom);
          el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY }));
        },
        height: (px) => { if (frame) frame.el.style.height = `${px}px`; },
        drawn: () => { setDrawn(posted); props.onPainted?.(); },
        // Not while the person types elsewhere, such as in the AI bar.
        opened: () => {
          if (typing(document.activeElement)) return;
          frame?.el.focus({ preventScroll: true });
          frame?.post({ t: "focus-form" });
        },
        undrawn: () => {
          undrawn = recordsMoved = true;
          if (!acting && !formWaits()) loadDropped();
        },
        unsaved: (dirty, editing) => {
          // An update draws the view again, so it also waits while an emptied
          // form is in use.
          if (frame) host()?.setUnsaved(props.extensionId, frame, dirty || editing);
          unsaved = dirty;
          inForm = editing;
          if (recordsMoved && !formWaits()) loadDropped();
        },
        placed: rowsPlaced,
        decide: (ids, verb) => void decideRows(ids, verb),
        part: (press, x, y) => {
          const el = frame!.el;
          const box = el.getBoundingClientRect();
          void parts?.press(press, { x: box.left + x, y: box.top + y, back: () => el.focus({ preventScroll: true }) });
        },
        merge: (ref) => {
          const [collection, id] = ref.split("/");
          if (collection !== props.extensionId || !mergeable(collection) || mergeOff(props.store, collection) !== "") return;
          void mergeWith(props.store, collection, id!, (into) => {
            if (into === props.path) return;
            if (props.main) goTo(into);
            else props.setPath(into);
          }).then(() => frame?.post({ t: "merge-closed", ref }));
        },
        ink: (m) => inkLink()?.message(m)
      });
      sendMerge();
    }
    // The slot is new whenever the view comes back from its fallback.
    if (slot && frame.el.parentElement !== slot) slot.append(frame.el);
    return frame;
  }
  // Only for the records of the extension that can be merged.
  const merges = createMemo(() => (store(), mergeable(props.extensionId) ? mergeOff(props.store, props.extensionId) : null));
  const sendMerge = () => { if (mergeable(props.extensionId)) frame?.post({ t: "merge-item", collection: props.extensionId, off: merges(), svg: MERGE_ICON }); };
  createEffect(on(merges, sendMerge));
  // The last load before an action whose render the frame still waits for to
  // put its controls back. A later load posts even the HTML already shown.
  let owed: number | null = null;
  function post(markup: string | null, view: ReturnType<typeof listed>) {
    const h = host();
    if (markup === null || !h) return;
    owed = null;
    undrawn = false;
    posted = { path: framePath(), tabs: view ? listTabs(markup, framePath()) : [] };
    const list = view && (posted.tabs.length || isList(posted.path));
    const to = ensureFrame(h);
    to.post({ t: "render", told: link!.told(), html: list ? underTabs(markup, posted.path, view.listing.form?.path) : markup, path: posted.path });
    setSlots({ path: framePath(), list: slotsOf(markup) });
  }
  createEffect(on([html, listed], ([markup, view]) => post(markup, view)));

  // The AI's waiting changes, drawn where the view's `ui.suggestions` slots
  // put them. The ones no slot shows stay in the list above the view, which
  // waits for the frame's answer so that it doesn't flash.
  const [slots, setSlots] = createSignal<{ path: string; list: ReturnType<typeof slotsOf> } | null>(null);
  const ownChanges = () => [...store().ai.proposals, ...store().ai.undoable].filter((a) => extensionOf(a, props.extensionId));
  const bulkKey = () => `timeline:${props.extensionId}`;
  // Why the last press on several rows left some of them waiting, by change.
  const refused = () => {
    const bulk = store().ai.bulks.get(bulkKey());
    return new Map(bulk?.failed.map((f) => [f.action.id, `Not ${bulk.verb === "reject" ? "dismissed" : "saved"}: ${f.error}`]));
  };
  const changes = createMemo(() => JSON.stringify([ownChanges().map((a) => [a.id, a.status, a.arguments, a.wait_reason]), [...refused()], store().pref("date_format"), store().today?.date]));
  const seen = new Map<string, Row>();
  let sent = 0;
  let sentRows: FrameSlot[] = [];
  let asked: ReadonlySet<string> = new Set();
  let showing: string | null = null;
  // Decided in the page, so the answer card doesn't list them once their
  // rows are gone.
  const decidedHere = new Set<string>();
  const [placed, setPlacedIds] = createSignal<ReadonlySet<string>>(new Set());
  const [checked, setChecked] = signalPer<ReadonlySet<string>>(() => props.path, new Set());
  const [late, setLate] = signalPer(() => props.path, false);
  createEffect(on(() => props.path, () => {
    const timer = setTimeout(() => setLate(true), PLACING_MS);
    onCleanup(() => clearTimeout(timer));
  }));
  const inPage = (id: string) => placed().has(id) || (!checked().has(id) && !late() && !error());

  async function sendRows() {
    const at = slots();
    if (!at || !frame) return;
    const n = ++sent;
    const ids = new Set(props.store.ai.proposals.filter((a) => extensionOf(a, props.extensionId)).map((a) => a.id));
    const rows = at.list.length ? await suggestedRows(props.store, props.extensionId, at.list, seen, refused()).catch(() => []) : [];
    if (n !== sent || !frame) return;
    sentRows = rows;
    asked = ids;
    if (at.list.length) frame.post({ t: "suggested-rows", n, path: at.path, slots: rows });
    else rowsPlaced(n, [], []);
  }
  createEffect(on([slots, changes, recordsVersion], () => void sendRows()));

  function rowsPlaced(n: number, rows: string[], tabs: string[]) {
    if (n !== sent || !frame) return;
    setPlacedIds(new Set([...rows, ...tabs]));
    setRows(rows);
    setChecked(asked);
    setPlaced(props.store, frame.el, slots()?.list.length ? { rows: new Set([...rows, ...decidedHere]), tabs: new Set(tabs), show: showRow } : null);
    if (showing && rows.includes(showing)) showRow(showing);
  }
  function showRow(id: string) {
    const tab = sentRows.find((s) => s.at && s.ids.includes(id))?.at;
    showing = tab ? id : null;
    if (tab) return goTo(tab);
    frame?.el.focus();
    frame?.post({ t: "show-row", id });
  }

  // The frame can only decide what it was sent, and only as its buttons say.
  async function decideRows(ids: string[], verb: "apply" | "reject" | "undo") {
    const rows = new Map(sentRows.filter((s) => !s.at).flatMap((s) => s.items).map((r) => [r.id, r]));
    const actions = ids.flatMap((id) => props.store.ai.actions.get(id) ?? []);
    const fits = actions.length === ids.length && ids.every((id) => rows.has(id) && (verb === "undo") === !rows.get(id)!.accept);
    const { ai } = props.store;
    const key = bulkKey();
    try {
      if (!fits) return;
      for (const id of ids) decidedHere.add(id);
      // Read first: a dismiss strips the change of what this looks at.
      const keeps = verb !== "reject" || canReopen(actions);
      // What failed last time goes when the next decision starts.
      if (!ai.bulks.get(key)?.running) ai.bulks.delete(key);
      const here = ai.fromHere();
      if (actions.length === 1) await decideWithUndo(props.store, actions[0], verb);
      else await bulkWithUndo(props.store, key, actions, verb);
      if (!here()) return;
      const done = actions.map((a) => ai.latest(a)).filter((a) => a.status === (verb === "reject" ? "rejected" : "applied"));
      // One accepted change has Undo on its row, and one refused has said why.
      const many = actions.length > 1;
      const past = verb === "reject" ? "dismissed" : "saved";
      const missed = many ? actions.length - done.length : 0;
      const partly = missed ? `${done.length ? `${done.length} ${past}, ` : ""}${missed} not ${past}` : "";
      const back = verb === "reject" ? (keeps ? done : []) : verb === "apply" && many ? done.filter((a) => a.undoable) : [];
      if (back.length) {
        const whole = verb === "apply" ? kindSummary(back, true) : back.length === 1 ? `Dismissed “${rows.get(back[0].id)!.named}”` : `Dismissed ${back.length} suggestions`;
        const text = partly || whole;
        if (verb === "apply") notice({ text, action: { label: "Undo", run: () => void bulkWithUndo(props.store, key, back.map((a) => ai.latest(a)).filter((a) => a.status === "applied"), "undo") } });
        else undoNote(text, () => putBack(back));
      } else if (partly) notice({ kind: "failed", text: partly });
      await sendRows();
    } finally {
      frame?.post({ t: "decided" });
    }
  }

  // The server strips a dismissed change of a run that read encrypted
  // records, as Needs you (needs_you.tsx) also checks before it offers Undo.
  const canReopen = (actions: AiAction[]) => !keysFor(props.store).encryptedCollections().length && !actions.some((a) => a.read_updated_at);

  // Undo of a dismiss: the changes nobody has decided differently since.
  // It throws when one fails, so that the notice says why.
  async function putBack(dismissed: AiAction[]) {
    const { ai } = props.store;
    const actions = dismissed.map((a) => ai.latest(a)).filter((a) => a.status === "rejected");
    ai.bulks.delete(bulkKey());
    const [failed] = await ai.bulk(`${bulkKey()}:back`, actions, "reopen");
    if (failed) throw new Error(failed.error);
  }

  // The parts of the page that the app draws whole (app_parts.ts).
  let parts: ReturnType<typeof import("./app_parts").appParts> | null = null;
  let left = false;
  createEffect(on([slots, () => store()], async ([at], before) => {
    if (at === before?.[0]) return parts?.changed();
    const markup = html() ?? "";
    if (!parts && !markup.includes("data-app-part")) return;
    const m = await import("./app_parts");
    if (left) return;
    parts ??= m.appParts(props.store, props.nav, props.extensionId, (message) => frame?.post(message), () => load(formWaits), setStep);
    parts.show(html() ?? "", slots()?.path ?? props.path);
  }));
  onCleanup(() => { left = true; parts?.end(); });

  // Handwriting, in a view registered with `ink: true`: a pen writes on
  // the records it shows, and a mouse with the Pen tool pressed.
  const inkWanted = createMemo(() => handwritingOn() && entry()?.ink === true && html() !== null);
  const [inkTool, setInkTool] = createSignal<MouseTool>(null);
  const [inkLink, setInkLink] = createSignal<FrameInkLink | null>(null);
  createEffect(on(inkWanted, (wanted) => {
    if (!wanted) { setInkTool(null); return; }
    let gone = false;
    void import("./frame_ink").then(({ linkFrameInk }) => {
      const h = host();
      if (gone || !frame || !h) return;
      const link = linkFrameInk(frame, props.store, props.extensionId, h.collectionsOf(props.extensionId), inkTool);
      setInkLink(link);
    });
    onCleanup(() => {
      gone = true;
      inkLink()?.dispose();
      setInkLink(null);
    });
  }));
  let gone!: () => void;
  const viewGone = new Promise<void>((done) => (gone = done));
  onCleanup(() => {
    if (frame) {
      host()?.setUnsaved(props.extensionId, frame, false);
      setPlaced(props.store, frame.el, null);
    }
    frame?.destroy();
    gone();
  });

  // `n`: the action that brought the toast.
  function toast(t: ViewToast, n: number) {
    const undo = t.undo;
    viewNotice(t, undo ? () => act(undo.action, { value: undo.value }, { undoes: n, quiet: true }) : null, viewGone);
  }

  // The latest list search sent while another action ran; it runs when that
  // one ends. Any other action sent then is dropped, so none runs twice.
  let nextSearch: { name: string; data: Record<string, unknown>; path: string } | null = null;
  onCleanup(() => { nextSearch = null; });

  // True when done. A form's failure answers its message, which the frame
  // shows by the form's Save; any other failure shows above the view.
  // `undoes`: the number of the action that this one puts back.
  async function act(name: string, data: Record<string, unknown>, sent: Partial<FrameAct> & { undoes?: number } = {}): Promise<boolean | string> {
    const { n, form, inside, quiet, undoes } = sent;
    const h = host();
    if (!h) return false;
    if (busy()) {
      if (!LIST_SEARCH.test(name)) return false;
      nextSearch = { name, data, path: props.path };
      return true;
    }
    setBusy(true);
    const before = owed;
    owed = generation;
    try {
      const version = props.store.extensionRecordsVersion;
      const next = await h.viewAction(props.extensionId, props.viewId, name, data, props.path);
      // A render started before the form was saved is no answer to it.
      if (form) shown = generation;
      if (next.toast) toast(next.toast, n ?? 0);
      if (next.path !== props.path) {
        nextSearch = null;
        goTo(next.path, { replace: true });
      }
      // Pressed outside a form with unsaved changes, such as Undo in a
      // notice: drawing now would drop what was typed.
      else if (unsaved && !form && !inside) {
        recordsMoved = true;
        setError(null);
        frame?.post({ t: "done", n, undone: undoes });
        if (!next.toast && !quiet) notice({ text: "Done. This page updates once you save or clear the form." });
      }
      // An action that wrote records has started the next render already,
      // unless its form had unsaved changes.
      else if (form || recordsMoved || version === props.store.extensionRecordsVersion) load();
      return true;
    } catch (e) {
      // Null means that a render has reached the frame since. Otherwise an
      // earlier action may still wait for its own.
      if (owed !== null) owed = before;
      if (form) return (e as Error).message || "Not saved. Try again.";
      fail((e as Error).message);
      return false;
    } finally {
      setBusy(false);
      const search = nextSearch;
      nextSearch = null;
      if (search && search.path === props.path) void act(search.name, search.data);
    }
  }

  // A bare key pressed while the app has the keyboard clicks the frame's
  // element marked with it, when this view is on screen and no dialog is.
  // Presses inside the frame never reach this window.
  function key(e: KeyboardEvent) {
    if (!frame || !link || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typing(e.target) || inAi(e.target)) return;
    // The space bar presses the button that has focus.
    if (e.key === " " && e.target instanceof Element && e.target.closest("button, summary, [role=button]")) return;
    // `/` is for the search on Highlights, and the frame is out of sight.
    if (highlights() || frame.el.contains(e.target as Node)) return;
    if (!body?.isConnected || (typeof body.checkVisibility === "function" && !body.checkVisibility())) return;
    if (document.querySelector("[role='dialog'], [role='alertdialog']")) return;
    const message = link.shortcut(e);
    if (!message) return;
    e.preventDefault();
    // It moves the cursor to a field, which needs the keyboard in the frame.
    if (e.key === "/") frame.el.focus();
    frame.post(message);
  }
  onMount(() => window.addEventListener("keydown", key));
  onCleanup(() => window.removeEventListener("keydown", key));

  // The same prompt as Settings' Install, so the tab fills in where it is.
  async function installHere() {
    const h = host();
    if (!h) return;
    const settings = await import("../screens/settings/extensions");
    if (!props.store.manager) return notice({ kind: "failed", text: settings.MANAGERS_ONLY });
    let index: IndexEntry[] = [];
    if (!await attempt(async () => { index = await h.index(); })) return;
    const wanted = index.find((e) => e.id === props.extensionId);
    const found = index.find((e) => e.id === wanted?.partOf) ?? wanted;
    if (!found) return notice({ kind: "failed", text: "Not installed: the extension index has no such extension" });
    await settings.installAndEnable(h, found);
  }

  return (
    <>
    <Show when={tabbed()}>{(view) => (
      <CollectionTabs store={props.store} nav={props.nav} extensionId={view().extensionId} collection={view().listing.collection} label={view().listing.name} route={viewRoute(view().extensionId, view().id)}
        id={tabsId} tabs={ownTabs()} value={chosenTab()} onPick={pickTab} onSaved={props.main ? undefined : props.setSaved} controls={setRowSlot}>
        <CollectionActions store={props.store} nav={props.nav} view={view()} onNew={goTo} />
      </CollectionTabs>
    )}</Show>
    <Show when={listedOff()}>{(off) => (
      <CollectionTabs store={props.store} nav={props.nav} extensionId={props.extensionId} collection={off()[0]} label={off()[1].name} route={viewRoute(props.extensionId, props.viewId)}
        id={tabsId} value={props.saved ?? undefined} onPick={props.main ? undefined : pickTab} onSaved={props.main ? undefined : props.setSaved} controls={setRowSlot} />
    )}</Show>
    <Show when={(tabbed() || listedOff()) && props.saved}>{(id) => <div {...collectionPanel(tabsId, id())}><OpenView store={props.store} nav={props.nav} id={id()} slot={rowSlot()} /></div>}</Show>
    {/* Hidden, not taken out: a frame that leaves the page loads again. */}
    <div ref={body} class="ext-view-body" hidden={!!(tabbed() || listedOff()) && !!props.saved} {...(props.saved ? {} : tabbed() ? collectionPanel(tabsId, chosenTab()) : listedOff() ? collectionPanel(tabsId) : {})} aria-busy={busy() ? "true" : undefined}>
      <Show when={error() && !highlights()}><div class="ext-error" role="alert">{error()}</div></Show>
      {/* Code is installed per device; turning it on is synced. */}
      <Show when={entry()} fallback={
        <Show when={!arriving()} fallback={<p class="empty ext-loading">Loading</p>}>
        <Show when={missing()} fallback={own() ? <p class="empty">{host()?.ownMissing()}</p> : <p class="empty">This tab's extension is off. <a href={`#/${extensionSettingsRoute(props.extensionId)}`}>Turn it on</a></p>}>
          <p class="empty"><Show when={missingName()} fallback="This tab's extension">{(name) => <span class="missing-name" title={name()}>{name()}</span>}</Show> isn't installed on this device. <Button variant="link" onClick={() => void installHere()}>Install it</Button></p>
        </Show>
        </Show>
      }>
        <Show when={highlights()} fallback={<ExtensionProposals store={props.store} extensionId={props.extensionId} inPage={inPage} />}>
          <Suspense><HighlightsTab store={props.store} nav={props.nav} onPainted={props.onPainted} /></Suspense>
        </Show>
        <Show when={html() === null && !highlights()}><p class="empty ext-loading">Loading</p></Show>
        <Show when={inkLink()}>{(link) => (
          <div class="ink-tools ext-ink-tools" role="toolbar" aria-label="Handwriting">
            <IconButton size="sm" label="Pen" pressed={inkTool() === "pen"} onClick={() => setInkTool(inkTool() === "pen" ? null : "pen")}><PenTool size={16} /></IconButton>
            <Show when={inkTool()}>
              <IconButton size="sm" label="Eraser" pressed={inkTool() === "eraser"} onClick={() => setInkTool("eraser")}><Eraser size={16} /></IconButton>
              <IconButton size="sm" label="Undo" disabled={!link().canUndo()} onClick={() => link().undo()}><Undo2 size={16} /></IconButton>
            </Show>
          </div>
        )}</Show>
        <div ref={(el) => { slot = el; if (frame && frame.el.parentElement !== el) el.append(frame.el); }} class="ext-frame-slot" hidden={highlights()} />
      </Show>
    </div>
    </>
  );
}
