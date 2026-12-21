import type { JSX } from "solid-js"

import { cn } from "~/lib/utils"

type ThemeSwatchProps = {
  // Keys tokens by name without dashes, as keysTokens() returns them.
  colors: Record<string, string>
  class?: string
}

// A theme drawn small as Keys draws the app: its case around a module that
// holds a grey key and the accent key, each on its ledge.
const ThemeSwatch = (props: ThemeSwatchProps) => {
  const style = (): JSX.CSSProperties => ({
    "--sw-case": props.colors.case,
    "--sw-module": props.colors.bg,
    "--sw-key": props.colors.key,
    "--sw-ledge": props.colors.ledge,
    "--sw-accent": props.colors.accent,
    "--sw-accent-ledge": props.colors["accent-ledge"]
  })
  return <span class={cn("theme-swatch", props.class)} style={style()} aria-hidden="true"><i /><i /></span>
}

export { ThemeSwatch }
export type { ThemeSwatchProps }
