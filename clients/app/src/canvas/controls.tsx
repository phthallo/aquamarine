// The controls that float over a canvas: the zoom pill, the menu that a
// right-click or a long press opens, and the bar over the selection. They
// sit inside the surface root with data-canvas-chrome, which the surface and
// the ink layer leave alone, so a press on them never pans or draws.

import { createSignal, For, Show, type Component, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { Circle, Ellipsis, Minus, Plus, type LucideProps } from "lucide-solid";
import { Button } from "~/ui/button";
import { ColorSwatches } from "~/ui/color-swatches";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { IconButton } from "~/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover";
import { nextTask } from "../next_task";
import { keyLabel } from "../screens/palette";
import { presetVar } from "./model";

// A menu entry: an action, a submenu, a set of choices, or a separator.
export type MenuIcon = Component<LucideProps>;
export type MenuEntry =
  | { label: string; run: () => void; icon?: MenuIcon; keys?: string; danger?: boolean }
  | { label: string; items: MenuEntry[] }
  | { label: string; value: string; options: readonly (readonly [string, string])[]; choose: (value: string) => void }
  | "-";

// The canvas colours by name, the first being none: JSON Canvas presets 1-6.
export const COLOURS = [["none", "None"], ["1", "Red"], ["2", "Orange"], ["3", "Yellow"], ["4", "Green"], ["5", "Cyan"], ["6", "Purple"]] as const;
const swatchFill = (c: string) => (c === "none" ? "var(--surface)" : `var(${presetVar(c)})`);

// Stops a press on a control from reaching the surface below it: Solid
// hands a portal's events on through the component tree.
const keep = (e: Event) => e.stopPropagation();

function Entries(props: { entries: MenuEntry[] }) {
  return (
    <For each={props.entries}>
      {(entry) => {
        if (entry === "-") return <DropdownMenuSeparator />;
        if ("items" in entry) return (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{entry.label}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent data-canvas-chrome onPointerDown={keep}><Entries entries={entry.items} /></DropdownMenuSubContent>
          </DropdownMenuSub>
        );
        if ("options" in entry) return (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{entry.label}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent data-canvas-chrome onPointerDown={keep}>
              <DropdownMenuRadioGroup value={entry.value} onChange={entry.choose}>
                <For each={entry.options}>{([value, label]) => <DropdownMenuRadioItem value={value} closeOnSelect>{label}</DropdownMenuRadioItem>}</For>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        );
        return (
          <DropdownMenuItem class={entry.danger ? "text-destructive" : undefined} onSelect={entry.run}>
            <Show when={entry.icon}>{(icon) => <Dynamic component={icon()} size={16} aria-hidden="true" />}</Show>
            {entry.label}
            <Show when={entry.keys}>{(k) => <DropdownMenuShortcut class="canvas-keys">{keyLabel(k())}</DropdownMenuShortcut>}</Show>
          </DropdownMenuItem>
        );
      }}
    </For>
  );
}

// A menu at a client point, or above it. Closing it hands focus back to
// `onClose`. With `sheet` it is a phone's bottom sheet with that title. `first`: the first
// entry starts picked.
export function PointMenu(props: { at: { x: number; y: number }; above?: boolean | undefined; sheet?: string | undefined; first?: boolean | undefined; label: string; entries: MenuEntry[]; onClose: () => void }) {
  return (
    <DropdownMenu open onOpenChange={(open) => { if (!open) props.onClose(); }} getAnchorRect={() => ({ x: props.at.x, y: props.at.y, width: 0, height: 0 })} placement={props.above ? "top-start" : "bottom-start"}>
      <DropdownMenuTrigger as="span" class="canvas-menu-anchor" aria-hidden="true" tabindex="-1" />
      <DropdownMenuContent sheet={props.sheet} aria-label={props.label} class="canvas-menu" data-canvas-chrome onPointerDown={keep}
        // The first row is picked at once, so Enter right after a double-click
        // takes it. After the menu's own focus, which picks none.
        onOpenAutoFocus={(e: Event) => { const menu = e.currentTarget as HTMLElement; if (props.first) nextTask(() => menu.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true })); }}>
        <Entries entries={props.entries} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ZoomPill(props: { zoom: number; onStep: (factor: number) => void; onFit: () => void; onActual: () => void; onSelection?: (() => void) | undefined }) {
  return (
    <div class="canvas-pill canvas-zoom" data-canvas-chrome data-bottom-chrome role="toolbar" aria-label="Zoom" onPointerDown={keep}>
      <IconButton size="sm" label="Zoom out" title={`Zoom out (${keyLabel("-")})`} onClick={() => props.onStep(1 / 1.25)}><Minus size={16} /></IconButton>
      <DropdownMenu placement="top-end">
        <DropdownMenuTrigger as={Button} size="sm" variant="ghost" class="canvas-zoom-level" aria-label={`Zoom ${Math.round(props.zoom * 100)}%, zoom options`}>{Math.round(props.zoom * 100)}%</DropdownMenuTrigger>
        <DropdownMenuContent data-canvas-chrome onPointerDown={keep}>
          <DropdownMenuItem onSelect={props.onFit}>Zoom to fit<DropdownMenuShortcut class="canvas-keys">{keyLabel("Shift+1")}</DropdownMenuShortcut></DropdownMenuItem>
          <DropdownMenuItem onSelect={props.onActual}>Zoom to 100%<DropdownMenuShortcut class="canvas-keys">{keyLabel("Shift+0")}</DropdownMenuShortcut></DropdownMenuItem>
          <Show when={props.onSelection}>{(go) => <DropdownMenuItem onSelect={go()}>Zoom to selection<DropdownMenuShortcut class="canvas-keys">{keyLabel("Shift+2")}</DropdownMenuShortcut></DropdownMenuItem>}</Show>
        </DropdownMenuContent>
      </DropdownMenu>
      <IconButton size="sm" label="Zoom in" title={`Zoom in (${keyLabel("+")})`} onClick={() => props.onStep(1.25)}><Plus size={16} /></IconButton>
    </div>
  );
}

export interface BarAction { label: string; icon: JSX.Element; run: (e?: MouseEvent) => void; keys?: string }

// The selection bar's place in connect mode: what a tap does, and Cancel.
export function ConnectBar(props: { x: number; y: number; below: boolean; hint: string; onCancel: () => void }) {
  return (
    <div class="canvas-pill canvas-selection-bar" classList={{ below: props.below }} data-canvas-chrome role="toolbar" aria-label="Connect"
      style={{ left: `${props.x}px`, top: `${props.y}px` }} onPointerDown={keep} onDblClick={keep}>
      <span class="canvas-connect-hint">{props.hint}</span>
      <Button size="sm" variant="ghost" onClick={props.onCancel}>Cancel</Button>
    </div>
  );
}

// The bar over the selection: its colour, the actions, and More, which opens
// the full menu. Placed by the surface at a point within the root.
export function SelectionBar(props: { x: number; y: number; below: boolean; colour?: { value: string; choose: (value: string) => void } | undefined; actions: BarAction[]; onMore: (at: { x: number; y: number }) => void }) {
  const [colours, setColours] = createSignal(false);
  return (
    <div class="canvas-pill canvas-selection-bar" classList={{ below: props.below }} data-canvas-chrome role="toolbar" aria-label="Selection"
      style={{ left: `${props.x}px`, top: `${props.y}px` }} onPointerDown={keep} onDblClick={keep}>
      <Show when={props.colour}>{(c) => (
        <Popover open={colours()} onOpenChange={setColours} placement="top">
          <PopoverTrigger as={IconButton} size="sm" label={`Colour: ${COLOURS.find(([v]) => v === c().value)?.[1] ?? "None"}`}>
            <Circle size={16} fill={swatchFill(c().value)} stroke="var(--line-strong)" />
          </PopoverTrigger>
          <PopoverContent class="w-auto p-2" data-canvas-chrome onPointerDown={keep}>
            <div onClick={() => setColours(false)}>
              <ColorSwatches label="Colour" colors={COLOURS.map(([v]) => v)} value={c().value} onChange={c().choose} fill={swatchFill} />
            </div>
          </PopoverContent>
        </Popover>
      )}</Show>
      <For each={props.actions}>{(a) => <IconButton size="sm" label={a.label} title={a.keys ? `${a.label} (${keyLabel(a.keys)})` : a.label} onClick={a.run}>{a.icon}</IconButton>}</For>
      <IconButton size="sm" label="More" onClick={(e: MouseEvent) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); props.onMore({ x: r.left, y: r.bottom }); }}><Ellipsis size={16} /></IconButton>
    </div>
  );
}
