import { splitProps, type JSX } from "solid-js"
import { Check, X } from "lucide-solid"

import { cn } from "~/lib/utils"

type CheckButtonProps = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "children"> & {
  done: boolean
  // Closed as won't do: a muted cross in place of the check. `done` is true too.
  wontDo?: boolean
  onCheck: (e: MouseEvent) => void
  // The task's title, so a screen reader hears which task each tick is for.
  label: string
}

const CheckButton = (props: CheckButtonProps) => {
  const [local, others] = splitProps(props, ["done", "wontDo", "onCheck", "class", "label"])
  return (
    <button
      type="button"
      class={cn("check-btn", local.done && (local.wontDo ? "skipped" : "on"), local.class)}
      aria-label={local.wontDo ? `Reopen ‘${local.label}’, marked won't do` : local.done ? `Reopen ‘${local.label}’` : `Mark ‘${local.label}’ done`}
      onClick={(e) => local.onCheck(e)}
      {...others}
    >
      {local.wontDo ? <X size={12} stroke-width={3} /> : <Check size={12} stroke-width={3} />}
    </button>
  )
}

export { CheckButton }
export type { CheckButtonProps }
