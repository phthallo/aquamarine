// What the tabs of Workflows and agents share: how a run reads, and the
// level and filter menus.
import { createEffect, For, onCleanup, type JSX } from "solid-js";
import { ArrowLeft, ChevronDown, X } from "lucide-solid";
import { IconButton } from "~/ui/icon-button";
import type { Store } from "../../store";
import type { AiAction, AiRun, Workflow } from "../../types";
import { Button } from "~/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { runResult } from "../../run_result";
import { dayLabel, fmtDay, fmtTime } from "../../format";
import { dayOf } from "../../zone";
import { LEVEL_NOTES, levelName, LEVELS, type Level } from "../../workflow_levels";
import type { useLoad } from "../settings/row";
import "../../styles/later/extension.css";

export type Loaded<T> = ReturnType<typeof useLoad<T>>;

export type PageTab = "workflows" | "agents" | "runs" | "ready-made";

export const usesModel = (w: { steps?: { kind: string }[] | null | undefined; tool?: string | null | undefined }) => (w.steps?.length ? w.steps.some((s) => s.kind === "ai") : !w.tool);

// "today at 07:00", on the workspace's clock.
export const dayAndTime = (iso: string, timeFormat?: string, tz?: string) => `${fmtDay(dayOf(new Date(iso), tz), dayOf(new Date(), tz))} at ${fmtTime(iso, timeFormat, tz)}`;

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// The time for a run of today, else its day.
export function shortWhen(iso: string, timeFormat?: string, tz?: string) {
  const [day, today] = [dayOf(new Date(iso), tz), dayOf(new Date(), tz)];
  return day === today ? fmtTime(iso, timeFormat, tz) : dayLabel(day, today);
}

// How a run stands, in a few words, and whether it waits for the member (`open`,
// so its row starts open). `text` is the `result` with what else came of the run (`also`).
export function runState(store: Store, r: AiRun): { text: string; result: string; also?: string | undefined; tone?: "warn" | "error"; open: boolean } {
  const latest = r.actions.map((a) => store.ai.latest(a));
  const count = (wanted: (a: AiAction) => boolean) => latest.filter(wanted).length;
  const saved = (a: AiAction) => a.status === "applied" || (a.status === "proposed" && !!a.auto_apply);
  const told = (a: AiAction) => a.tool === "notify_me";
  const proposed = count((a) => a.status === "proposed" && !a.auto_apply);
  const { text, tone, also } = runResult({
    status: r.status === "cancelled" ? "stopped" : r.status,
    retrying: r.retrying,
    asks: r.asks,
    proposed,
    failed: count((a) => a.status === "failed"),
    made: count((a) => saved(a) && !told(a)),
    saving: count((a) => a.status === "proposed" && saved(a) && !told(a)),
    undone: count((a) => a.status === "undone"),
    dismissed: count((a) => a.status === "rejected"),
    sent: count((a) => saved(a) && told(a))
  });
  const more = also && also.charAt(0).toLowerCase() + also.slice(1);
  return {
    text: more ? `${text}, ${more}` : text,
    result: text,
    also: more,
    open: proposed > 0 || !!r.asks,
    ...(tone === "review" ? { tone: "warn" } : tone === "failed" && { tone: "error" })
  };
}

// A workflow's level as quiet text that opens the four levels.
export function LevelMenu(props: { name: string; level: Level; disabled?: (level: Level) => string | undefined; onLevel: (level: Level) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger as={Button} size="sm" variant="ghost" class="workflows-pick" aria-label={`Changes for ${props.name}: ${levelName(props.level)}`}>
        {levelName(props.level)}<ChevronDown size={12} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent sheet={`Changes for ${props.name}`}>
        <DropdownMenuRadioGroup value={props.level} onChange={(next: string) => { if (next !== props.level) props.onLevel(next as Level); }}>
          <For each={LEVELS}>{([level, label]) => (
            <DropdownMenuRadioItem value={level} closeOnSelect disabled={!!props.disabled?.(level)} title={props.disabled?.(level)}>
              <span class="flex flex-col">{label}<span class="text-xs text-muted-foreground">{LEVEL_NOTES[level]}</span></span>
            </DropdownMenuRadioItem>
          )}</For>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// One filter of a list: its name while it shows everything (`all` with
// `showAll`), else the choice. "" is no filter.
export function FilterMenu(props: { label: string; all: string; showAll?: boolean; options: readonly (readonly [string, string])[]; value: string; onChange: (value: string) => void }) {
  const chosen = () => props.options.find(([value]) => value === props.value)?.[1] ?? (props.showAll ? props.all : undefined);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger as={Button} size="sm" variant="ghost" class="workflows-pick" aria-label={chosen() ? `${props.label}: ${chosen()}` : props.label}>
        {chosen() ?? props.label}<ChevronDown size={12} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent sheet={props.label}>
        <DropdownMenuRadioGroup value={props.value} onChange={props.onChange}>
          <DropdownMenuRadioItem value="" closeOnSelect>{props.all}</DropdownMenuRadioItem>
          <For each={props.options}>{([value, label]) => <DropdownMenuRadioItem value={value} closeOnSelect>{label}</DropdownMenuRadioItem>}</For>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function SearchBox(props: { label: string; value: string; onInput: (text: string) => void }) {
  return (
    <input type="search" class="search-box" placeholder="Search" aria-label={props.label} autocomplete="off" maxlength="200"
      value={props.value} onInput={(e) => props.onInput(e.currentTarget.value)} />
  );
}

// A saved view's table, with this page's columns.
export function Table(props: { label?: string; labelledBy?: string; children: JSX.Element }) {
  return (
    <div class="ext-table">
      <table class="gview-table workflows-table" aria-label={props.label} aria-labelledby={props.labelledBy}>{props.children}</table>
    </div>
  );
}

// The open record beside its list. In a narrow tile or on a phone it takes
// the whole page, with a back arrow on the left in place of Close. Back leaves
// for the list, so like any way off the screen it keeps edits without asking.
// `record`: the open record's id; its row scrolls into view in the list.
export function Pane(props: { id: string; title: string; record?: string | undefined; onBack: () => void; onClose: () => void; actions?: JSX.Element; children: JSX.Element }) {
  let pane!: HTMLElement;
  createEffect(() => {
    void props.record;
    const frame = requestAnimationFrame(() => {
      // Its sticky heading is already in view, so focus on it doesn't scroll
      // a form opened from far down the page to its top.
      if (pane.firstElementChild!.getBoundingClientRect().top > pane.getBoundingClientRect().top + 1) pane.scrollIntoView({ block: "start" });
      const list = pane.parentElement?.querySelector<HTMLElement>(".workflows-list");
      const row = list?.querySelector<HTMLElement>('[aria-current="true"]');
      if (!list || !row?.offsetParent) return;
      const [box, at] = [list.getBoundingClientRect(), row.getBoundingClientRect()];
      const head = list.querySelector("thead")?.getBoundingClientRect().height ?? 0;
      // The list alone: scrollIntoView would move the page too.
      if (at.top < box.top + head || at.bottom > box.bottom) list.scrollTop += at.top - box.top - (box.height - at.height) / 2;
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });
  return (
    // `settings`: the forms in it are drawn by styles/app/settings.css.
    <aside ref={pane} class="workflow-pane settings" aria-labelledby={props.id} onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); props.onClose(); } }}>
      <header class="workflow-pane-head">
        <IconButton label="Back" size="sm" class="workflow-pane-back" onClick={() => props.onBack()}><ArrowLeft size={16} aria-hidden="true" /></IconButton>
        <h2 id={props.id} tabIndex={-1}>{props.title}</h2>
        {props.actions}
        <IconButton label="Close" size="sm" class="workflow-pane-close" onClick={() => props.onClose()}><X size={16} aria-hidden="true" /></IconButton>
      </header>
      {props.children}
    </aside>
  );
}
