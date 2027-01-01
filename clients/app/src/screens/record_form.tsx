// The layout that the task, the event and the routine form share: the text on the
// left and the rows on the right, or the text first where the form is narrow, and
// its buttons under both, which never scroll away.
import { onCleanup, Show, type JSX } from "solid-js";
import { DialogTitle } from "~/ui/dialog";
import { FormActions, FormMenu } from "~/ui/form-actions";
import { observeTile } from "~/ui/responsive";
import "../styles/later/task_editor.css";

// Fits a textarea to its text so the form scrolls instead of the box.
export function grow(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
}

export function RecordForm(props: {
  title: string;
  // The record's name, where the rows come between it and the text on a narrow form.
  head?: JSX.Element;
  text: JSX.Element;
  rows: JSX.Element;
  // What keeps the record from being saved or sent, above the buttons.
  notes?: JSX.Element;
  menu?: (() => JSX.Element) | undefined;
  // A button beside the menu.
  action?: JSX.Element;
  status: string;
  // Save is outlined while the form holds another main button.
  quiet?: boolean;
  // There is nothing to save, so it only closes.
  readOnly?: boolean;
  // Save is off.
  disabled?: boolean;
  onSave: () => void;
  onFocusOut?: () => void;
}) {
  return (
    <form
      class="te"
      novalidate
      ref={(el) => onCleanup(observeTile(el, () => el.querySelectorAll("textarea").forEach(grow)))}
      onSubmit={(e) => { e.preventDefault(); props.onSave(); }}
      onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); props.onSave(); } }}
      onFocusOut={() => props.onFocusOut?.()}
    >
      <DialogTitle class="sr-only">{props.title}</DialogTitle>
      <Show when={"head" in props} fallback={
        <div class="te-body">
          <div class="te-main">{props.text}</div>
          <div class="te-props">{props.rows}</div>
        </div>
      }>
        <div class="te-body headed">
          <div class="te-main">{props.head}</div>
          <div class="te-props">{props.rows}</div>
          <div class="te-main">{props.text}</div>
        </div>
      </Show>
      {props.notes}
      <FormActions submit={props.readOnly ? undefined : "Save"} cancel={props.readOnly ? "Close" : undefined} variant={props.quiet ? "outline" : "default"} disabled={props.disabled} start={<>
        <Show when={props.menu}>{(menu) => <FormMenu>{menu()()}</FormMenu>}</Show>
        {props.action}
        <span class="muted" role="status">{props.status}</span>
      </>} />
    </form>
  );
}
