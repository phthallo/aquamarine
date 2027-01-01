import { Show, type JSX } from "solid-js"
import { Ellipsis } from "lucide-solid"

import { Button } from "~/ui/button"
import { DialogCancel } from "~/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "~/ui/dropdown-menu"

// The buttons of a form or a question, in one place everywhere: at the right
// end Cancel and then the main button, and at the left end what else it does.
export function FormActions(props: {
  // The main button's words. Without it there is only Cancel, as Close.
  submit?: string | undefined
  // Without it the main button submits its form.
  onSubmit?: (() => void) | undefined
  variant?: "default" | "destructive" | "danger-quiet" | "outline" | undefined
  disabled?: boolean | undefined
  submitRef?: (el: HTMLButtonElement) => void
  cancel?: string | undefined
  // Without it Cancel closes the dialog around the form, as Escape does.
  onCancel?: (() => void) | undefined
  cancelRef?: (el: HTMLButtonElement) => void
  size?: "default" | "sm"
  // The left end: a menu, a third button, then the form's status.
  start?: JSX.Element
}) {
  return (
    <div class="form-actions">
      <div class="start">{props.start}</div>
      <Show when={props.onCancel} fallback={<DialogCancel variant="outline" size={props.size} label={props.cancel} />}>
        <Button class="cancel" variant="outline" type="button" size={props.size} ref={props.cancelRef} onClick={() => props.onCancel!()}>{props.cancel ?? "Cancel"}</Button>
      </Show>
      <Show when={props.submit}>
        <Button type={props.onSubmit ? "button" : "submit"} variant={props.variant} size={props.size} disabled={props.disabled} ref={props.submitRef} onClick={() => props.onSubmit?.()}>{props.submit}</Button>
      </Show>
    </div>
  )
}

// What else a form does with its record, behind "…" at the left end.
export function FormMenu(props: { children: JSX.Element }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger as={Button} size="icon" variant="ghost" aria-label="More actions" title="More actions"><Ellipsis /></DropdownMenuTrigger>
      <DropdownMenuContent class="[&_svg]:size-4">{props.children}</DropdownMenuContent>
    </DropdownMenu>
  )
}
