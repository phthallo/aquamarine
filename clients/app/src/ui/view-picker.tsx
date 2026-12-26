import { For, Show, type Component } from "solid-js"
import { SlidersHorizontal, type LucideProps } from "lucide-solid"

import { Button } from "~/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "~/ui/dropdown-menu"
import { atMost, useTileSize } from "~/ui/responsive"

export type ViewOption<T extends string> = { id: T; name: string; icon: Component<LucideProps> }

// A menu or popover that something other than its trigger opens too, which
// then takes the focus back in `closed`.
export interface Panel { open: () => boolean; setOpen: (open: boolean) => void; closed: () => void }

// How a screen shows its data: the Display key of a row of view tabs. In a
// compact tile it is only the icon.
export const ViewPicker = <T extends string>(props: { label: string; options: readonly ViewOption<T>[]; value: T; onChange: (value: T) => void; panel?: Panel }) => {
  let el: HTMLButtonElement | undefined
  const size = useTileSize(() => el)
  const current = () => props.options.find((o) => o.id === props.value) ?? props.options[0]
  return (
    <DropdownMenu {...(props.panel && { open: props.panel.open(), onOpenChange: props.panel.setOpen })}>
      <DropdownMenuTrigger as={Button} ref={el} size="sm" variant="outline" class="view-picker" aria-label={`${props.label}: ${current().name}`} title={props.label}>
        <SlidersHorizontal size={14} aria-hidden="true" />
        <Show when={!atMost(size(), "compact")}><span>{props.label}</span></Show>
      </DropdownMenuTrigger>
      <DropdownMenuContent onCloseAutoFocus={() => props.panel?.closed()}>
        <DropdownMenuRadioGroup value={props.value} onChange={(v: string) => props.onChange(v as T)}>
          <For each={props.options}>{(o) => (
            <DropdownMenuRadioItem value={o.id} closeOnSelect><o.icon size={14} aria-hidden="true" />{o.name}</DropdownMenuRadioItem>
          )}</For>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
