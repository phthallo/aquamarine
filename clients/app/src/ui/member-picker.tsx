import { For, Show } from "solid-js"
import { ChevronDown } from "lucide-solid"

import { Button } from "~/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuGroupLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "~/ui/dropdown-menu"

// The radio value for nobody; a user id is a UUID, so it never matches one.
const NONE = "none"

// `disabled`: shown, but not to choose, and `note` says why.
export type PickedMember = { user_id: string; name: string; you?: boolean; disabled?: boolean; note?: string | null }

// Picks one member of a workspace, one of its agents, or nobody. `value` is
// a user id, or "" for nobody, which needs the words `none`; someone no longer in the lists shows as
// "Former member".
export const MemberPicker = (props: { id: string; label: string; none?: string; members: readonly PickedMember[]; agents?: readonly PickedMember[]; value: string; onChange: (userId: string) => void }) => {
  const nameOf = (m: PickedMember) => (m.you ? `${m.name} (you)` : m.name)
  const agents = () => props.agents ?? []
  const current = () => {
    if (!props.value) return props.none ?? ""
    const member = [...props.members, ...agents()].find((m) => m.user_id === props.value)
    return member ? nameOf(member) : "Former member"
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger as={Button} id={props.id} type="button" size="sm" variant="outline" class="member-picker" aria-label={`${props.label}: ${current()}`}>
        <span class="min-w-0 truncate">{current()}</span>
        <ChevronDown size={12} aria-hidden="true" class="chev" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuRadioGroup value={props.value || NONE} onChange={(v: string) => props.onChange(v === NONE ? "" : v)}>
          <For each={props.members}>{(m) => <DropdownMenuRadioItem value={m.user_id} disabled={!!m.disabled} closeOnSelect>{nameOf(m)}<Show when={m.note}>{(note) => <DropdownMenuShortcut class="tracking-normal opacity-100">{note()}</DropdownMenuShortcut>}</Show></DropdownMenuRadioItem>}</For>
          <Show when={agents().length}>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuGroupLabel>Agents</DropdownMenuGroupLabel>
              <For each={agents()}>{(m) => <DropdownMenuRadioItem value={m.user_id} closeOnSelect>{m.name}</DropdownMenuRadioItem>}</For>
            </DropdownMenuGroup>
          </Show>
          <Show when={props.none}>
            <Show when={props.members.length || agents().length}><DropdownMenuSeparator /></Show>
            <DropdownMenuRadioItem value={NONE} closeOnSelect>{props.none}</DropdownMenuRadioItem>
          </Show>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
