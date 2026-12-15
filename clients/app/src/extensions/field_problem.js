// Why a field fails the checks its markup asks for, in the words the
// toolkit's own form checks use. frame.js and the app's own forms
// (ui/check_fields.ts) share it. frame_host.ts puts this file's source in
// front of frame.js inside the frame, so it must not import anything.
export function problemOf(el) {
  var v = el.validity;
  if (v.valueMissing) return el.tagName === "SELECT" ? "Choose one" : "Required";
  if (v.typeMismatch) return el.type === "email" ? "Enter an email address, such as name@example.com" : el.type === "url" ? "Enter a web address, such as https://example.com" : "Check this";
  if (v.badInput) return el.type === "number" ? "Enter a number" : el.type === "date" ? "Enter a date" : "Check this";
  if (v.rangeUnderflow) return `At least ${el.min}`;
  if (v.rangeOverflow) return `At most ${el.max}`;
  if (v.stepMismatch) return el.step === "1" ? "Enter a whole number" : "Check this";
  if (v.tooShort) return `At least ${el.minLength} characters`;
  if (v.tooLong) return `At most ${el.maxLength} characters`;
  if (v.patternMismatch) return el.title || "Check the format";
  return el.validationMessage || "Check this";
}
