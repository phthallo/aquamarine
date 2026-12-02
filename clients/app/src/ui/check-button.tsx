import { splitProps, type JSX } from "solid-js"
import { Check } from "lucide-solid"

import { cn } from "~/lib/utils"

type CheckButtonProps = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "children"> & {
  done: boolean
  onCheck: (e: MouseEvent) => void
}

const CheckButton = (props: CheckButtonProps) => {
  const [local, others] = splitProps(props, ["done", "onCheck", "class"])
  return (
    <button
      type="button"
      class={cn("check-btn", local.done && "on", local.class)}
      aria-label={local.done ? "Reopen" : "Done"}
      onClick={(e) => local.onCheck(e)}
      {...others}
    >
      <Check size={12} stroke-width={3} />
    </button>
  )
}

export { CheckButton }
export type { CheckButtonProps }
