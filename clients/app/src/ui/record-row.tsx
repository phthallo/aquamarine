import type { Component, JSX } from "solid-js"
import { children, Show, splitProps } from "solid-js"
import { Dynamic } from "solid-js/web"
import type { LucideProps } from "lucide-solid"

import { cn } from "~/lib/utils"

type RowBase = {
  icon?: Component<LucideProps>
  // Shown instead of the icon when set: a page's own emoji, a colour dot, a key hint.
  glyph?: JSX.Element
  title: JSX.Element
  when?: JSX.Element
  class?: string
}

type LinkRowProps = RowBase &
  Omit<JSX.AnchorHTMLAttributes<HTMLAnchorElement>, keyof RowBase | "children" | "onClick"> & { href: string; onClick?: never }

type ButtonRowProps = RowBase &
  Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, keyof RowBase | "children" | "onClick" | "type"> & { onClick: (e: MouseEvent) => void; href?: never }

// Not clickable as a whole, so trailing controls can sit inside it.
type StaticRowProps = RowBase & { href?: never; onClick?: never; children?: JSX.Element }

type RecordRowProps = LinkRowProps | ButtonRowProps | StaticRowProps

const RecordRow = (props: RecordRowProps) => {
  const [local, others] = splitProps(props as RowBase & { children?: JSX.Element }, ["icon", "glyph", "title", "when", "class", "children"])
  const glyph = children(() => local.glyph)
  const body = (
    <>
      <span class="icon">
        <Show when={glyph()} fallback={local.icon && <Dynamic component={local.icon} size={16} />}>{glyph()}</Show>
      </span>
      <span class="title">{local.title}</span>
      <Show when={local.when !== undefined}><span class="when">{local.when}</span></Show>
      {local.children}
    </>
  )
  const cls = () => cn("page-row", local.class)
  if (props.href !== undefined) return <a class={cls()} {...(others as JSX.AnchorHTMLAttributes<HTMLAnchorElement>)}>{body}</a>
  if (props.onClick) return <button type="button" class={cls()} {...(others as JSX.ButtonHTMLAttributes<HTMLButtonElement>)}>{body}</button>
  return <div class={cls()} {...(others as JSX.HTMLAttributes<HTMLDivElement>)}>{body}</div>
}

export { RecordRow }
export type { RecordRowProps }
