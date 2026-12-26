// Where focus goes when a row of a form's list, such as other names, is
// added or removed. TextRows (text-rows.tsx) uses it, and an extension's
// frame gets this file's source in front of frame.js, so it must not import
// anything.

// `row` was just added: its text field, or else its first control.
export function focusAddedRow(row) {
  (row.querySelector('input:not([type="hidden"], [type="checkbox"], [type="radio"]), textarea') || row.querySelector("button, input, select"))?.focus();
}

// The row at `at` is gone. `removes` are the remove buttons left and `add`
// the button that adds a row. A button, as a field would open the keyboard
// of a phone.
export function focusAfterRemove(removes, at, add) {
  (removes[at] || add)?.focus();
}
