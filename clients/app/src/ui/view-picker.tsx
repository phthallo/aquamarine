import { For, Show, type Component } from "solid-js"
import { Dynamic } from "solid-js/web"
import { ChevronDown, type LucideProps } from "lucide-solid"

import { Button } from "~/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "~/ui/dropdown-menu"
import { atMost, useTileSize } from "~/ui/responsive"

export type ViewOption<T extends string> = { id: T; name: string; icon: Component<LucideProps> }

// A topbar dropdown for choosing how a screen shows its data. It shows the
// current view's icon and name; in a compact tile only the icon.
export const ViewPicker = <T extends string>(props: { label: string; options: readonly ViewOption<T>[]; value: T; onChange: (value: T) => void }) => {
  let el: HTMLButtonElement | undefined
  const size = useTileSize(() => el)
  const current = () => props.options.find((o) => o.id === props.value) ?? props.options[0]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger as={Button} ref={el} size="sm" variant="outline" class="view-picker" aria-label={`${props.label}: ${current().name}`} title={props.label}>
        <Dynamic component={current().icon} size={14} aria-hidden="true" />
        <Show when={!atMost(size(), "compact")}><span>{current().name}</span></Show>
        <ChevronDown size={13} aria-hidden="true" class="chev" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuRadioGroup value={props.value} onChange={(v: string) => props.onChange(v as T)}>
          <For each={props.options}>{(o) => (
            <DropdownMenuRadioItem value={o.id} closeOnSelect><o.icon size={14} aria-hidden="true" />{o.name}</DropdownMenuRadioItem>
          )}</For>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
