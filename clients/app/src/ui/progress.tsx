import { cn } from "~/lib/utils"

type ProgressProps = {
  value: number
  max: number
  label: string
  tone?: "accent" | "ok" | "warn"
  over?: boolean
  class?: string
}

const Progress = (props: ProgressProps) => {
  const fraction = () => (props.max > 0 ? Math.min(1, Math.max(0, props.value / props.max)) : 0)
  return (
    <div
      class={cn("meter", props.class)}
      role="progressbar"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={props.max}
      aria-valuenow={props.value}
    >
      <span
        class={cn("meter-fill", props.tone === "ok" && "ok", props.tone === "warn" && "warn", props.over && "over")}
        style={{ transform: `scaleX(${fraction()})` }}
      />
    </div>
  )
}

export { Progress }
export type { ProgressProps }
