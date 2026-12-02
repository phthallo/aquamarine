import type { JSX } from "solid-js"
import { ChevronLeft, ChevronRight } from "lucide-solid"

import { cn } from "~/lib/utils"
import { IconButton } from "~/ui/icon-button"

// Previous and next around whatever sits between them: a Today button or
// the range being shown.
type StepperProps = {
  unit: string
  onStep: (direction: -1 | 1) => void
  disabled?: boolean
  class?: string
  children?: JSX.Element
}

const Stepper = (props: StepperProps) => (
  <div class={cn("stepper", props.class)} role="group" aria-label={`Change ${props.unit}`}>
    <IconButton label={`Previous ${props.unit}`} disabled={props.disabled} onClick={() => props.onStep(-1)}>
      <ChevronLeft size={16} />
    </IconButton>
    {props.children}
    <IconButton label={`Next ${props.unit}`} disabled={props.disabled} onClick={() => props.onStep(1)}>
      <ChevronRight size={16} />
    </IconButton>
  </div>
)

export { Stepper }
export type { StepperProps }
