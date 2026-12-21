import type { JSX } from "solid-js"

import { cn } from "~/lib/utils"

type ThemeSwatchProps = {
  // Keys tokens by name without dashes, as keysTokens() returns them.
  colors: Record<string, string>
  class?: string
}

// A theme drawn small as Keys draws the app: its case around a module that
// holds a grey button and the accent button.
const ThemeSwatch = (props: ThemeSwatchProps) => {
  const style = (): JSX.CSSProperties => ({
    "--sw-case": props.colors.case,
    "--sw-module": props.colors.bg,
    "--sw-key": props.colors.key,
    "--sw-accent": props.colors.accent
  })
  return <span class={cn("theme-swatch", props.class)} style={style()} aria-hidden="true"><i /><i /></span>
}

export { ThemeSwatch }
export type { ThemeSwatchProps }
