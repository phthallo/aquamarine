import { For } from "solid-js"
import { ChevronDown } from "lucide-solid"

import { Button } from "~/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/ui/dropdown-menu"

// The radio value for nobody; a user id is a UUID, so it never matches one.
const NONE = "none"

export type PickedMember = { user_id: string; name: string; you?: boolean }

// Picks one member of a workspace, or nobody. `value` is a user id, or ""
// for nobody; a member no longer in the list shows as "Former member".
export const MemberPicker = (props: { id: string; label: string; none: string; members: readonly PickedMember[]; value: string; onChange: (userId: string) => void }) => {
  const nameOf = (m: PickedMember) => (m.you ? `${m.name} (you)` : m.name)
  const current = () => {
    if (!props.value) return props.none
    const member = props.members.find((m) => m.user_id === props.value)
    return member ? nameOf(member) : "Former member"
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger as={Button} id={props.id} type="button" size="sm" variant="outline" class="member-picker" aria-label={`${props.label}: ${current()}`}>
        <span>{current()}</span>
        <ChevronDown size={13} aria-hidden="true" class="chev" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuRadioGroup value={props.value || NONE} onChange={(v: string) => props.onChange(v === NONE ? "" : v)}>
          <For each={props.members}>{(m) => <DropdownMenuRadioItem value={m.user_id} closeOnSelect>{nameOf(m)}</DropdownMenuRadioItem>}</For>
          <DropdownMenuSeparator />
          <DropdownMenuRadioItem value={NONE} closeOnSelect>{props.none}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
