import { splitProps, type JSX } from "solid-js";
import { EmptyState } from "./empty-state";

// The frame every pane widget is built from, so widgets share one padding,
// one text size, one heading and one empty line. Styled by `.widget-body`,
// `.widget-heading` and `.widget-body .empty` in app.css; a pane sets
// `data-tile` on the body's parent for the size rules.

export function WidgetBody(props: JSX.HTMLAttributes<HTMLDivElement>) {
  const [own, rest] = splitProps(props, ["class", "children"]);
  return <div {...rest} class={own.class ? `widget-body ${own.class}` : "widget-body"}>{own.children}</div>;
}

// A section heading inside a widget.
export function WidgetHeading(props: { children: JSX.Element }) {
  return <h3 class="widget-heading">{props.children}</h3>;
}

// What a widget says when it has nothing to show, with the one action that
// fills it when there is one.
export function WidgetEmpty(props: { text: string; action?: JSX.Element }) {
  return <EmptyState size="line" title={props.text} action={props.action} />;
}
