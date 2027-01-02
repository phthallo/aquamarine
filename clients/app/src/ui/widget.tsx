import { createSignal, splitProps, type JSX } from "solid-js";
import { Button } from "./button";
import { EmptyState } from "./empty-state";

// The frame every pane widget is built from, so widgets share one padding,
// one text size, one heading and one empty line. Styled by `.widget-body`,
// `.widget-heading` and `.widget-body .empty` in app.css; a pane sets
// `data-tile` on the body's parent for the size rules.
//
// A tile can be any size from about 150 × 270 px to the whole window, so:
// - Put WidgetEmpty directly in WidgetBody: it centres in the room left,
//   unless the body has WidgetHeading sections, where it stays under its heading.
// - Put WidgetFailed there when the content didn't load.
// - Only a list of rows scrolls. A board, a grid or a month fits its tile at
//   every size: its rows and columns share the room (`minmax(0, 1fr)`), and a
//   small tile shows less in each. The task boards are fitted by `board` in
//   application.css, the months by screens/month_fit.ts.
// - A list keeps its rows at the top. A fixed set of rows (days, counts)
//   goes in a direct child with the `fill-rows` class and a
//   `grid-auto-rows` of `minmax(min-content, 1fr)`, or a length in place of
//   `1fr` to stop the rows growing past it in a tall tile.
// - Columns are `minmax(0, 1fr)`, never `1fr`, so a narrow tile shrinks
//   them instead of clipping the last one.
// - Check it with script/widget-sweep.mjs at every size, in every theme.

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

// What a widget says in place of content that didn't load. It stays, with the
// focus on its button, until `retry` has brought the content.
export function WidgetFailed(props: { text: string; retry: () => unknown }) {
  const [busy, setBusy] = createSignal(false);
  const again = async () => {
    if (busy()) return;
    setBusy(true);
    try { await props.retry(); } finally { setBusy(false); }
  };
  return <WidgetEmpty text={props.text} action={<Button variant="link" size="sm" aria-disabled={busy() || undefined} onClick={() => void again()}>Try again</Button>} />;
}
