// A task in the member's own browser: the card that suggests it under an
// answer, its sites and steps while it runs, and its results. Approvals are
// given in the browser's own tab, which asks for them; this only says that
// one waits.
import { createEffect, createMemo, createSignal, For, Match, Show, Switch, untrack } from "solid-js";
import { Check } from "lucide-solid";
import type { Nav } from "./shell";
import type { Store } from "../store";
import type { AiAction, AiRun, BrowserSite, BrowserTask, Page } from "../types";
import { askText, followTask, remember, resultCards, resultsOf, sitesDone, startedFrom, startLink, startTask, stateLine, suggestionOf, type Followed, type ResultCard, type SuggestedBlock } from "../browser_task";
import { useStore } from "../solid";
import { ApiError } from "../api";
import { attempt, notice } from "../notify";
import { noteTitle } from "../format";
import { openExternal } from "../platform";
import { Button } from "~/ui/button";
import { decideWithUndo } from "~/ui/proposal-row";
import { openDialog } from "~/ui/dialog";
import { Sheet } from "~/ui/sheet";
import { TOUCH_PHONE } from "~/ui/responsive";

import "../styles/browser_task.css";

type Go = Pick<Nav, "page"> & Partial<Pick<Nav, "aiThread">>;

// The extension runs in a computer's browser only.
const onPhone = () => /Android|iPhone|iPad/i.test(navigator.userAgent) || !!window.matchMedia?.(TOUCH_PHONE).matches;

const hostOf = (address: string) => { try { return new URL(address).hostname.replace(/^www\./, ""); } catch { return address; } };

const pageOf = (store: Store, id: string | null | undefined): Page | undefined => (id ? store.pages.get(store.serverId(id)) ?? store.pages.get(id) : undefined);

// The canvas the thread was started on, else the one on screen.
function canvasOf(store: Store, route: string, run: AiRun) {
  const [head, id] = route.split("/");
  const spot = store.ai.threads.find((t) => t.runs.some((r) => r.id === run.id))?.spot?.page;
  return [spot, head === "page" ? id : undefined].map((p) => pageOf(store, p)).find((p) => p?.kind === "canvas" && !p.archived_at);
}

// Runs a press. The buttons are disabled meanwhile, which would drop the
// focus, and focus_return.ts would put it on the row that opened the sheet.
// So `section` holds it, then the pressed button if it is still there.
async function press(section: () => HTMLElement | null | undefined, act: () => unknown) {
  const pressed = document.activeElement as HTMLElement | null;
  const hold = () => {
    const el = section();
    if (!el) return;
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
  };
  const held = section();
  if (!pressed || !held?.contains(pressed)) { await act(); return; }
  hold();
  await act();
  if (!held.isConnected) hold();
  else if (document.activeElement === held && pressed.isConnected) pressed.focus({ preventScroll: true });
}

// Under an answer: what the task would do, until the member starts it, then
// the task itself.
export function SuggestedTask(props: { store: Store; nav: Go; route: () => string; run: AiRun; at: number; block: SuggestedBlock }) {
  const store = useStore(props.store);
  const [busy, setBusy] = createSignal(false);
  let section: HTMLElement | undefined;
  const shown = (el: HTMLElement) => { section = el; };
  const key = () => `${props.run.id}:${props.at}`;
  const canvas = () => canvasOf(store(), props.route(), props.run);
  const start = async () => {
    setBusy(true);
    try { await attempt(() => startTask(props.store, key(), props.block, canvas()?.id)); } finally { setBusy(false); }
  };
  return (
    <Switch>
      <Match when={startedFrom(key())}>{(id) => <StartedTask store={props.store} nav={props.nav} id={id()} title={props.block.title} again={start} ref={shown} />}</Match>
      <Match when={startedFrom(key()) === ""}>
        <section class="browser-task-cancelled" aria-label={props.block.title} ref={shown}>
          <span class="muted">Cancelled “{props.block.title}”</span>
          <Show when={!onPhone()}><Button size="sm" variant="outline" disabled={busy()} onClick={() => void press(() => section, start)}>Start again</Button></Show>
        </section>
      </Match>
      <Match when={props.run.status === "done"}>
        <section class="browser-task" aria-label={props.block.title} ref={shown}>
          <p class="browser-task-title">{props.block.title}</p>
          <p class="browser-task-prompt">{props.block.prompt}</p>
          <dl class="browser-task-facts">
            <Show when={props.block.sites.length}><dt>Sites</dt><dd>{props.block.sites.map(hostOf).join(", ")}</dd></Show>
            <dt>Saves to</dt><dd>{canvas() ? noteTitle(canvas()) : "A new canvas"}</dd>
          </dl>
          <Show when={!onPhone()} fallback={<p class="browser-task-line">Start it from a computer</p>}>
            <div class="browser-task-actions">
              <Button size="sm" disabled={busy()} onClick={() => void press(() => section, start)}>Start</Button>
              <Button size="sm" variant="outline" disabled={busy()} onClick={() => void press(() => section, () => remember(key(), ""))}>Cancel</Button>
            </div>
          </Show>
        </section>
      </Match>
    </Switch>
  );
}

function StartedTask(props: { store: Store; nav: Go; id: string; title: string; again: () => Promise<void>; ref: (el: HTMLElement) => void }) {
  const followed = followTask(props.store, () => props.id);
  return (
    <section class="browser-task" aria-label={props.title} data-run={props.id} ref={props.ref}>
      <TaskView store={props.store} nav={props.nav} followed={followed} title={props.title} again={props.again} />
    </section>
  );
}

const SITE_STATES = { next: "Next", now: "Now", waiting: "Needs you" } as const;

function SiteRow(props: { site: BrowserSite }) {
  const detail = () => props.site.step ?? props.site.note;
  return (
    <li class="browser-site" data-state={props.site.state ?? undefined} aria-current={props.site.state === "now" ? "step" : undefined}>
      <span class="browser-site-text">
        <span class="browser-site-name">{props.site.site}</span>
        <Show when={detail()}><span class="browser-site-step">{detail()}</span></Show>
      </span>
      <Show when={props.site.state}>{(state) => (
        <span class="browser-site-state">
          <Show when={state() !== "done" && SITE_STATES[state() as keyof typeof SITE_STATES]} fallback={<><Check size={16} aria-hidden="true" /><span class="sr-only">Done</span></>}>{(word) => word()}</Show>
        </span>
      )}</Show>
    </li>
  );
}

// The task's run: where it is and what waits for the member, the buttons,
// and its sites, then its results. `title` is left out where a sheet's head
// has it, and `again` where the task can't be started from. `talk` opens the
// conversation that suggested the task, which starts it again there.
export function TaskView(props: { store: Store; nav: Go; followed: Followed; title?: string; again?: (() => Promise<void>) | undefined; talk?: (() => Promise<unknown>) | undefined }) {
  const [busy, setBusy] = createSignal(false);
  let view!: HTMLDivElement;
  const section = () => view.closest<HTMLElement>("section, [role=dialog]");
  const run = () => props.followed.run();
  const task = () => run()?.browser;
  const going = () => run()?.status === "running";
  const sites = (t: BrowserTask) => t.sites.filter((s) => s.ticked);
  const line = () => {
    const t = task();
    if (props.followed.unreachable()) return "Can't reach the server";
    if (!t) return "Loading";
    if (onPhone() && t.state === "ready") return "Open it from a computer";
    if (onPhone() && t.state === "paused" && t.paused_by !== "start" && !t.connected) return "Paused. Open it from a computer";
    return stateLine(t);
  };
  const asks = () => (going() ? task()!.waiting.map(askText) : []);
  // While `planning` the address opens nothing yet.
  const opens = (t: BrowserTask) => !!startLink(run()!.id, t) && !t.connected && (t.state === "ready" || t.state === "paused") && !onPhone();
  const send = (write: () => Promise<AiRun>) => press(section, async () => {
    setBusy(true);
    try { await attempt(async () => props.followed.take(await write())); } finally { setBusy(false); }
  });
  const pause = () => send(() => props.store.api.pauseBrowserTask(run()!.id));
  const stop = () => send(() => props.store.api.cancelAiRun(run()!.id));
  // Pressed straight through: a browser blocks a tab opened after a wait.
  const open = () => void attempt(() => openExternal(props.store.server + startLink(run()!.id, task()!)!));
  return (
    <div class="browser-task-view" ref={view}>
      <Show when={!props.followed.gone()} fallback={<p class="browser-task-line" role="status">This task was deleted</p>}>
        <Show when={props.title}><p class="browser-task-title">{props.title}</p></Show>
        <Show when={!task() || going()}>
          <div class="browser-task-status">
            {/* The count changes as the task works, so it stands outside
                what a screen reader announces. It floats beside the line,
                so it comes first. */}
            <Show when={task()?.state === "running" || task()?.state === "paused"}><span class="browser-task-count">{sitesDone(task()!)}</span></Show>
            <div role="status">
              <p class="browser-task-line" data-waiting={asks().length ? "" : undefined}>{line()}</p>
              <Show when={asks().length}>
                <ul class="browser-task-asks" aria-label="Waiting for you"><For each={asks()}>{(ask) => <li>{ask}</li>}</For></ul>
              </Show>
            </div>
          </div>
        </Show>
        <Show when={task()}>{(t) => (
          <Show when={going()} fallback={<Ended store={props.store} nav={props.nav} run={run()!} section={section} again={props.again} talk={props.talk} />}>
            <Show when={t().state !== "ended"}>
              <div class="browser-task-actions" data-even={t().state === "running" ? "" : undefined}>
                {/* Before the member allows the sites an open tab isn't
                    connected either, so it isn't the button to press. */}
                <Show when={opens(t())}><Button size="sm" variant={t().paused_by === "start" || props.followed.unreachable() ? "outline" : "default"} onClick={open}>Open browser</Button></Show>
                <Show when={t().state === "running"}><Button size="sm" variant="outline" disabled={busy()} onClick={() => void pause()}>Pause</Button></Show>
                <Button size="sm" variant="outline" disabled={busy()} onClick={() => void stop()}>{t().state === "ready" ? "Cancel" : "Stop"}</Button>
              </div>
            </Show>
            <Show when={sites(t()).length}>
              <ul class="browser-sites" aria-label="Sites"><For each={sites(t())}>{(site) => <SiteRow site={site} />}</For></ul>
            </Show>
          </Show>
        )}</Show>
      </Show>
    </div>
  );
}

function Ended(props: { store: Store; nav: Go; run: AiRun; section: () => HTMLElement | null; again?: (() => Promise<void>) | undefined; talk?: (() => Promise<unknown>) | undefined }) {
  const store = useStore(props.store);
  const [busy, setBusy] = createSignal(false);
  const results = () => {
    const action = resultsOf(props.run);
    return action && store().ai.latest(action);
  };
  const canvasId = (action: AiAction) => (action.arguments.id as string | undefined) ?? action.created_id ?? action.result?.id;
  const title = (action: AiAction) => {
    const page = pageOf(store(), canvasId(action));
    return page ? noteTitle(page) : String(action.arguments.title ?? "") || "A canvas";
  };
  // The canvas the results go on, when there is one already.
  const onto = (action: AiAction) => pageOf(store(), action.arguments.id as string | undefined);
  const busily = (act: () => Promise<unknown>) => press(props.section, async () => {
    setBusy(true);
    try { await act(); } finally { setBusy(false); }
  });
  const decide = (action: AiAction, verb: "apply" | "reject" | "undo") => busily(() => decideWithUndo(props.store, action, verb));
  const short = () => props.run.status === "failed" || (props.run.browser!.ended_reason !== "finished" && !results());
  const again = () => (short() && !props.talk && !onPhone() ? props.again : undefined);
  return (
    <>
      <Show when={props.run.status === "failed"} fallback={<p class="browser-task-reply" role="status">{[props.run.browser!.reply?.reply, props.run.reply].filter(Boolean).join("\n\n") || stateLine(props.run.browser!)}</p>}>
        <p class="ai-error" role="alert">{props.run.error || "The task failed"}</p>
      </Show>
      <Show when={results()}>{(action) => (
        <>
          <Switch>
            <Match when={action().status === "proposed"}>
              <Show when={onto(action())}>{(page) => <p class="browser-task-line">Adds to {noteTitle(page())}</p>}</Show>
              <div class="browser-task-actions">
                <Button size="sm" disabled={busy()} onClick={() => void decide(action(), "apply")}>Add to canvas</Button>
                <Button size="sm" variant="ghost" disabled={busy()} onClick={() => void decide(action(), "reject")}>Discard</Button>
              </div>
            </Match>
            <Match when={action().status === "applied"}>
              <p class="browser-task-line" role="status">
                <span>Added to <Show when={canvasId(action())} fallback={title(action())}>{(id) => <Button variant="link" size="sm" onClick={() => props.nav.page(id())}>{title(action())}</Button>}</Show></span>
                <Show when={action().undoable}><Button variant="link" size="sm" tone="quiet" disabled={busy()} onClick={() => void decide(action(), "undo")}>Undo</Button></Show>
              </p>
            </Match>
            <Match when={action().status === "failed"}><p class="ai-error" role="alert">{action().error || "The results could not be added"}</p></Match>
            <Match when={action().status === "rejected"}><p class="browser-task-line" role="status">Discarded</p></Match>
            <Match when={action().status === "undone"}><p class="browser-task-line" role="status">Removed from {title(action())}</p></Match>
          </Switch>
          <Results cards={resultCards(action())} />
        </>
      )}</Show>
      <Show when={short() && props.talk}>{(talk) => (
        <div class="browser-task-actions"><Button size="sm" variant="outline" disabled={busy()} onClick={() => void busily(talk())}>Open in AI chat</Button></div>
      )}</Show>
      <Show when={again()}>{(start) => (
        <div class="browser-task-actions"><Button size="sm" variant="outline" disabled={busy()} onClick={() => void busily(start())}>Start again</Button></div>
      )}</Show>
    </>
  );
}

// Each result: its name and what makes up its price, the page it was read
// on, and the total. All of it was read from sites, so it shows as text.
export function Results(props: { cards: ResultCard[] }) {
  return (
    <ul class="browser-results" aria-label="Results">
      <For each={props.cards}>{(card) => (
        <li class="browser-result">
          <span class="browser-result-text">
            <span class="browser-result-name">{card.name || "Untitled"}</span>
            <Show when={card.parts.length}><span class="browser-result-parts">{card.parts.join(", ")}</span></Show>
            <Show when={card.link}>{(link) => (
              <a class="link browser-result-link" href={link().url} target="_blank" rel="noopener noreferrer" onClick={(e) => { e.preventDefault(); void attempt(() => openExternal(link().url)); }}>{link().text}</a>
            )}</Show>
          </span>
          <Show when={card.total}><span class="browser-result-total">{card.total}</span></Show>
        </li>
      )}</For>
    </ul>
  );
}

// Shows the card of the task `run` in the AI chat, which just opened, with its
// Start again, once both are drawn.
function showCard(run: string) {
  const until = Date.now() + 5000;
  const look = () => {
    const card = document.querySelector(`.ai-chat .browser-task[data-run="${run}"]`);
    const button = card?.querySelector<HTMLElement>(".browser-task-actions button");
    if (button) {
      card!.scrollIntoView({ block: "nearest" });
      button.scrollIntoView({ block: "nearest" });
      button.focus({ preventScroll: true });
    } else if (Date.now() < until) setTimeout(look, 100);
  };
  look();
}

// The task beside the screen, opened from Working now or Needs you. It
// stands apart from the row that opened it, which goes when the task ends.
export function showBrowserTask(store: Store, nav: Go, id: string, title: string) {
  const generation = store.generation;
  return openDialog((close) => {
    const current = useStore(store);
    createEffect(() => { if (current().stale(generation)) close(); });
    // The answer that suggested the task, which only the device that started it
    // knows. Any other task is started again from its own request.
    const key = suggestionOf(id) ?? id;
    const [answer, at] = key.split(":");
    const followed = followTask(store, () => startedFrom(key) || id);
    const [gone, setGone] = createSignal(!at || !nav.aiThread);
    const threadOf = () => store.ai.threads.find((t) => t.runs.some((r) => r.id === answer));
    const ended = createMemo(() => !!followed.run() && followed.run()!.status !== "running");
    createEffect(() => {
      if (!ended() || gone() || untrack(threadOf)) return;
      store.api.aiRunStatus(answer!).catch((e) => { if (e instanceof ApiError && e.status === 404) setGone(true); });
    });
    const again = async () => {
      const { prompt, browser } = followed.run()!;
      const sites = browser!.sites.filter((s) => s.ticked).map((s) => s.url).slice(0, 20);
      await attempt(() => startTask(store, key, { type: "browser_task", title: browser!.title, prompt, sites }));
    };
    const [open, setOpen] = createSignal(true);
    const leave = () => { setOpen(false); close(); };
    const talk = () => attempt(async () => {
      const { ai } = store;
      const thread = threadOf()?.id ?? await ai.fromHistory((await store.api.aiRunStatus(answer!)).conversation_id);
      if (thread === null) {
        setGone(true);
        notice({ text: "The conversation was deleted." });
      }
      if (!thread) return;
      while (!threadOf() && ai.find(thread)?.earlier && !store.stale(generation)) await ai.loadEarlier(thread);
      if (store.stale(generation)) return;
      const run = followed.run()!.id;
      leave();
      nav.aiThread!(thread);
      showCard(run);
    });
    return (
      <Sheet open={open()} onClose={leave} title={followed.run()?.browser?.title || title} class="browser-task-sheet">
        <TaskView store={store} nav={{ page: (page) => { nav.page(page); leave(); } }} followed={followed} again={followed.run()?.prompt ? again : undefined} talk={gone() ? undefined : talk} />
      </Sheet>
    );
  });
}
