// The builders behind `aquamarine.ui`. They run in the sandbox next to the
// extension's code and return HTML in the app's `ext-*` vocabulary; the
// controls that need the page (pickers, charts, reordering, confirmation,
// shortcuts) are marked with data attributes that the app's view fills in.
// Plain JavaScript, concatenated into the worker before guest.js, after
// the views' model.js, whose import line the sandbox drops.
import { fieldsOf, groupItems, valueText } from "../views/generic/model.js";
import { axisEnds } from "./chart_scale.js";

// HTML an extension can nest without it being escaped again. Builders
// return it, and `ui.html` passes it through; anything else is escaped.
export class Html {
  constructor(source) { this.source = String(source); }
  toString() { return this.source; }
}

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// null, undefined and booleans render nothing, so `${done && "Done"}` works.
function piece(value) {
  if (value == null || typeof value === "boolean") return "";
  if (value instanceof Html) return value.source;
  if (Array.isArray(value)) return value.map(piece).join("");
  return escapeHtml(value);
}

export function html(strings, ...values) {
  if (!Array.isArray(strings)) throw new Error("ui.html is a tagged template: ui.html`<p>${text}</p>`");
  let out = strings[0];
  values.forEach((value, i) => { out += piece(value) + strings[i + 1]; });
  return new Html(out);
}

const raw = (source) => new Html(source);
const attr = (name, value) => (value == null || value === false ? "" : value === true ? ` ${name}` : ` ${name}="${escapeHtml(value)}"`);

// Actions named "<kind>:<id>:<what>" belong to a builder and never reach
// the view's own `action`.
const LIST = "list";
const TABLE = "table";
const CRUD = "crud";
// The ways ui.crud can show its records, with the tab label of each.
const CRUD_VIEWS = { list: "List", table: "Table", board: "Board", gallery: "Gallery" };
const UNDO = "undo";
const COPY = "copy";
// How many toasts' Undo can still run; an older one has left the screen.
const UNDO_KEPT = 20;

// A list shows its sort and filter menus from this many records. Fewer fit on
// one screen, where search alone is enough.
const MENUS_FROM = 10;

// records.list answers at most PAGE records, and a collection holds at most
// MAX_RECORDS (ExtensionRecord::LIST_LIMIT and MAX_PER_COLLECTION).
const PAGE = 500;
const MAX_RECORDS = 5000;

// Form fields carry this prefix so a property called `name` or `id` does
// not collide with a form element's own properties, which the app's
// cleaning would remove.
const FIELD = "f.";

const ID = /^[a-z0-9_-]+$/;
function controlId(value, what) {
  if (typeof value !== "string" || !ID.test(value)) throw new Error(`${what} id must be lowercase letters, digits, - and _`);
  return value;
}

function strings(node, out = []) {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) for (const v of node) strings(v, out);
  else if (node && typeof node === "object") for (const v of Object.values(node)) strings(v, out);
  return out;
}

const humanize = (key) => String(key).replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const typeOf = (prop) => (Array.isArray(prop.type) ? prop.type.find((t) => t !== "null") : prop.type);
const pad = (n) => String(n).padStart(2, "0");

// Dates ------------------------------------------------------------------------

// "2026-11-05" is a day in the person's timezone, not midnight UTC, and
// "--11-05" a day of the year with no year.
function parseDate(value) {
  if (value instanceof Date) return { date: value, kind: "time" };
  const s = String(value ?? "");
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (day) return { date: new Date(+day[1], +day[2] - 1, +day[3]), kind: "day" };
  const yearless = /^--(\d{2})-(\d{2})$/.exec(s);
  if (yearless) return { date: new Date(2000, +yearless[1] - 1, +yearless[2]), kind: "yearless" };
  const date = new Date(s);
  return Number.isNaN(date.getTime()) ? null : { date, kind: "time" };
}

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const daysFrom = (now, date) => Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000);

// "in 3 days", or an age in the words of fmtRelative (format.ts). Null for
// one past that is over a day old, which shows its date.
function relative(date, dayOnly, now) {
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const days = daysFrom(now, date);
  const minutes = Math.round((date.getTime() - now.getTime()) / 60_000);
  if (dayOnly ? days < 0 : minutes <= 0) {
    const ago = -minutes;
    if (dayOnly || Math.round(ago / 60) >= 24) return null;
    return ago < 1 ? "just now" : ago < 60 ? `${ago} min ago` : `${Math.round(ago / 60)} h ago`;
  }
  if (!dayOnly && days === 0) return minutes < 60 ? rtf.format(minutes, "minute") : rtf.format(Math.round(minutes / 60), "hour");
  if (days < 7) return rtf.format(days, "day");
  if (days < 30) return rtf.format(Math.round(days / 7), "week");
  if (days < 365) return rtf.format(Math.round(days / 30), "month");
  return rtf.format(Math.round(days / 365), "year");
}

// The app's default date_format ("4 Nov 2026"). The app writes each
// `time.ext-time` again in the person's date_format and time_format before
// the frame shows it (enhance.ts), so the extension never needs them.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayMonth = (d) => `${d.getDate()} ${MONTHS[d.getMonth()]}`;
const clock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

// A day as fmtDay (format.ts) words it in a due date: "today", "Tue 5" within
// six days, then "Sat 12 Dec".
function nearDay(date, now) {
  const days = daysFrom(now, date);
  return { "-1": "yesterday", 0: "today", 1: "tomorrow" }[days] ?? (Math.abs(days) <= 6 ? `${DAYS[date.getDay()]} ${date.getDate()}` : null);
}

export function formatDate(value, { relative: rel = false, weekday = false } = {}) {
  const parsed = parseDate(value);
  if (!parsed) return new Html("");
  const { date, kind } = parsed;
  const now = new Date();
  const ymd = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const iso = kind === "yearless" ? `--${ymd.slice(5)}` : kind === "day" ? ymd : date.toISOString();
  const time = kind === "time" ? ` ${clock(date)}` : "";
  const full = kind === "yearless" ? dayMonth(date) : `${DAYS[date.getDay()]} ${dayMonth(date)} ${date.getFullYear()}${time}`;
  const year = kind !== "yearless" && date.getFullYear() !== now.getFullYear() ? ` ${date.getFullYear()}` : "";
  const words = rel && kind !== "yearless" ? relative(date, kind === "day", now) : null;
  // The app reads `data-weekday` to write the day again: "near" as a due
  // date, "date" as an age of over a day.
  const day = words != null || kind === "yearless" ? null : rel ? "date" : weekday ? "near" : null;
  const withDay = `${DAYS[date.getDay()]} ${dayMonth(date)}${year}`;
  const shown = words ?? (day === "date" ? withDay : day === "near" ? `${nearDay(date, now) ?? withDay}${time}` : `${dayMonth(date)}${year}${time}`);
  return html`<time class="ext-time" datetime="${iso}" title="${full}" data-date="${kind}"${raw(attr("data-relative", words != null) + attr("data-weekday", day))}>${shown}</time>`;
}

// Forms ------------------------------------------------------------------------

function fieldKind(prop) {
  if (!prop || typeof prop !== "object" || prop.readOnly) return null;
  if (typeof prop["x-input"] === "string") return prop["x-input"];
  if (prop.enum) return "select";
  const type = typeOf(prop);
  if (type === "boolean") return "checkbox";
  if (type === "integer" || type === "number") return "number";
  if (type === "array") {
    const items = prop.items || {};
    if (items.enum) return "checkboxes";
    return !items.type || items.type === "string" ? "lines" : null;
  }
  if (type === "string" || type == null) {
    if (prop.format === "date") return "date";
    if (prop.format === "date-time") return "datetime";
    if (prop.format === "email") return "email";
    if (prop.format === "uri") return "url";
    return (prop.maxLength || 0) > 200 ? "textarea" : "text";
  }
  return null;
}

function localDateTime(value) {
  const parsed = parseDate(value);
  if (!parsed) return "";
  const d = parsed.date;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const optionLabel = (prop, value) => (prop["x-labels"] && prop["x-labels"][value]) || String(value);

export function notePicker(name, value, { placeholder, required = false, kind } = {}) {
  const folder = kind === "folder";
  return html`<input type="text" class="ext-picker" data-picker="${folder ? "folder" : "note"}" name="${name}" value="${value || ""}" placeholder="${placeholder || (folder ? "Find a folder" : "Find a page")}"${raw(attr("required", required))}>`;
}

export function tagPicker(name, values, { placeholder = "Add a tag" } = {}) {
  const list = Array.isArray(values) ? values : [];
  return html`<input type="text" class="ext-picker" data-picker="tags" name="${name}" value="${list.join(", ")}" placeholder="${placeholder}">`;
}

export function choicesPicker(name, options, selected, { label = "Choose" } = {}) {
  const chosen = new Set(Array.isArray(selected) ? selected.map(String) : []);
  const items = (Array.isArray(options) ? options : []).map((o) =>
    html`<option value="${o.value}"${raw(chosen.has(String(o.value)) ? " selected" : "")}>${o.label}</option>`);
  return html`<select multiple class="ext-picker" data-picker="choices" name="${name}[]" aria-label="${label}">${items}</select>`;
}

// The host colours it like the tag's other chips. `link: false` draws it
// without opening the tag, for inside a row that is itself a button.
export function tag(name, { link = true } = {}) {
  if (typeof name !== "string" || !name.trim()) return html``;
  return link ? html`<button type="button" class="chip tag" data-tag="${name}">${name}</button>` : html`<span class="chip tag" data-tag="${name}">${name}</span>`;
}

const RECORD_REF = /^[a-z0-9][a-z0-9-]{1,63}\/[\w-]{1,64}$/;

// The app fills in the titles of the records these name; the extension
// only ever holds "<extension>/<record id>". `kinds` limits what it offers
// to those kinds of record, named as `x-ref` names them.
export function recordPicker(name, refs, { placeholder = "Link a person, recipe or other record", kinds } = {}) {
  const list = (Array.isArray(refs) ? refs : []).filter((r) => typeof r === "string" && RECORD_REF.test(r));
  return html`<input type="text" class="ext-picker" data-picker="records" name="${name}" value="${list.join(",")}" placeholder="${placeholder}"${raw(attr("data-kinds", kinds?.join(",")))}>`;
}

export function recordLink(ref) {
  return typeof ref === "string" && RECORD_REF.test(ref) ? html`<button type="button" class="ext-ref" data-ref="${ref}"></button>` : html``;
}

function control(kind, name, prop, value, required) {
  const req = raw(attr("required", required));
  switch (kind) {
    case "text": case "email": case "url":
      return html`<input type="${kind}" name="${name}" value="${value ?? ""}"${raw(attr("maxlength", prop.maxLength) + attr("minlength", prop.minLength))}${req}>`;
    case "textarea":
      return html`<textarea name="${name}" rows="4"${raw(attr("maxlength", prop.maxLength))}${req}>${value ?? ""}</textarea>`;
    case "number":
      return html`<input type="number" name="${name}" value="${value ?? ""}" step="${typeOf(prop) === "integer" ? "1" : "any"}"${raw(attr("min", prop.minimum) + attr("max", prop.maximum))}${req}>`;
    case "date":
      return html`<input type="date" name="${name}" value="${value ?? ""}"${req}>`;
    case "datetime":
      return html`<input type="datetime-local" name="${name}" value="${localDateTime(value)}"${req}>`;
    case "select":
      return html`<select name="${name}"${req}>${required ? "" : html`<option value="">None</option>`}${prop.enum.map((v) => html`<option value="${v}"${raw(attr("selected", String(v) === String(value ?? "")))}>${optionLabel(prop, v)}</option>`)}</select>`;
    case "lines":
      return html`<textarea name="${name}" rows="4">${Array.isArray(value) ? value.join("\n") : ""}</textarea>`;
    case "tags":
      return tagPicker(name, value);
    case "note":
      return notePicker(name, value, { required });
    case "records":
      return recordPicker(name, Array.isArray(value) ? value : []);
    case "image": {
      // The hidden field carries a stored handle, or an image chosen before
      // a failed save, so a retry keeps it.
      const shown = typeof value === "string" && value && !value.startsWith("data:") ? image(value, { size: 96 }) : "";
      return html`<span class="ext-image-field">${shown}<label class="ext-image-input"><input type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-image-input${raw(prop["x-original"] === true ? " data-image-original" : "")}><input type="hidden" name="${name}" value="${value ?? ""}"><span class="btn">${value ? "Replace image" : "Choose an image"}</span></label></span>`;
    }
    default:
      return null;
  }
}

function field(key, prop, value, required, error) {
  const kind = fieldKind(prop);
  if (!kind) return "";
  const name = FIELD + key;
  const label = prop.title || humanize(key);
  const hint = prop.description || (kind === "lines" ? "One per line" : "");
  const problem = error ? html`<small class="ext-field-error" role="alert">${error}</small>` : "";
  if (kind === "hidden") return html`<input type="hidden" name="${name}" value="${value ?? ""}">`;
  if (kind === "checkbox") {
    return html`<label class="ext-field ext-inline-field"><input type="checkbox" name="${name}" value="true"${raw(attr("checked", value === true))}><span>${label}</span>${problem}</label>`;
  }
  if (kind === "checkboxes") {
    const chosen = Array.isArray(value) ? value.map(String) : [];
    return html`<fieldset class="ext-fieldset"><legend>${label}</legend>${prop.items.enum.map((v) =>
      html`<label class="ext-field ext-inline-field"><input type="checkbox" name="${name}[]" value="${v}"${raw(attr("checked", chosen.includes(String(v))))}><span>${optionLabel(prop.items, v)}</span></label>`)}${problem}</fieldset>`;
  }
  const input = control(kind, name, prop, value, required);
  if (!input) return "";
  // The image control holds its own label, and labels do not nest.
  if (kind === "image") return html`<div class="ext-field${error ? " invalid" : ""}" role="group" aria-label="${label}"><span>${label}</span>${input}${hint ? html`<small>${hint}</small>` : ""}${problem}</div>`;
  return html`<label class="ext-field${error ? " invalid" : ""}"><span>${label}${required ? html` <abbr title="required">*</abbr>` : ""}</span>${input}${hint ? html`<small>${hint}</small>` : ""}${problem}</label>`;
}

function propertiesOf(schema, only) {
  const props = (schema && schema.properties) || {};
  const keys = Array.isArray(only) ? only.filter((k) => Object.hasOwn(props, k)) : Object.keys(props);
  return keys.map((key) => [key, props[key]]).filter(([, prop]) => fieldKind(prop));
}

export function buildForm(schema, values = {}, opts = {}) {
  const required = new Set((schema && schema.required) || []);
  const errors = opts.errors || {};
  const v = values || {};
  const fields = propertiesOf(schema, opts.fields).map(([key, prop]) => field(key, prop, v[key], required.has(key), errors[key]));
  // With a title it is a page: Cancel and Save sit beside the title.
  if (opts.title) return formPage({ back: opts.back, title: opts.title, action: opts.action || "save", fields, submit: opts.submit || "Save", cancel: opts.cancel, error: opts.error, confirm: opts.confirm });
  const error = opts.error ? html`<div class="ext-error" role="alert">${opts.error}</div>` : "";
  const cancel = opts.cancel != null ? html`<button type="button" class="btn" data-go="${opts.cancel}">Cancel</button>` : "";
  // The form's own message sits by Save, under the fields.
  return html`<form class="ext-form" data-action="${opts.action || "save"}"${raw(attr("data-confirm", opts.confirm))}>${fields}${error}<div class="form-actions">${cancel}<button type="submit" class="btn-primary">${opts.submit || "Save"}</button></div></form>`;
}

const listOf = (value) => (Array.isArray(value) ? value : value == null || value === "" ? [] : String(value).split(","));

// Turns submitted fields back into data that matches the schema. An empty
// field comes back as null, which records.update reads as "remove".
export function readForm(schema, fields = {}, opts = {}) {
  const required = new Set((schema && schema.required) || []);
  const data = {};
  const errors = {};
  for (const [key, prop] of propertiesOf(schema, opts.fields)) {
    const kind = fieldKind(prop);
    const name = FIELD + key;
    const value = fields[name];
    // An image field sends a newly chosen image or the stored handle; an
    // empty one leaves the stored image as it is.
    if (kind === "image") {
      if (typeof value === "string" && value) data[key] = value;
      continue;
    }
    let out = null;
    if (kind === "checkbox") out = value === "true" || value === true;
    else if (kind === "checkboxes" || kind === "tags" || kind === "records") out = [...new Set(listOf(value).map((s) => String(s).trim()).filter(Boolean))];
    else if (kind === "lines") out = String(value ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
    else if (value != null && String(value).trim() !== "") {
      const text = String(value).trim();
      if (kind === "number") {
        out = Number(text);
        if (!Number.isFinite(out)) { errors[key] = "Enter a number"; continue; }
        if (typeOf(prop) === "integer" && !Number.isInteger(out)) { errors[key] = "Enter a whole number"; continue; }
        if (prop.minimum != null && out < prop.minimum) { errors[key] = `At least ${prop.minimum}`; continue; }
        if (prop.maximum != null && out > prop.maximum) { errors[key] = `At most ${prop.maximum}`; continue; }
      } else if (kind === "datetime") {
        const d = new Date(text);
        if (Number.isNaN(d.getTime())) { errors[key] = "Enter a date and time"; continue; }
        out = d.toISOString();
      } else if (kind === "select" && !prop.enum.map(String).includes(text)) {
        errors[key] = "Pick one of the options"; continue;
      } else {
        out = prop.enum && typeOf(prop) !== "string" ? prop.enum.find((e) => String(e) === text) : text;
      }
    }
    const empty = out == null || (Array.isArray(out) && !out.length);
    if (required.has(key) && empty && kind !== "checkbox") errors[key] = "Required";
    data[key] = out;
  }
  return { data, errors, ok: Object.keys(errors).length === 0 };
}

const withoutNulls = (data) => Object.fromEntries(Object.entries(data).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length)));

// Small pieces ---------------------------------------------------------------

export function stats(items) {
  return html`<dl class="ext-stats">${(items || []).map((s) =>
    html`<div class="stat ext-stat"><dt class="l">${s.label}</dt><dd class="v">${s.value}</dd>${s.hint ? html`<small>${s.hint}</small>` : ""}</div>`)}</dl>`;
}

export function progress(value, max = 100, { label = "", text } = {}) {
  const top = Math.max(Number(max) || 0, 0);
  const now = Math.min(Math.max(Number(value) || 0, 0), top);
  return html`<div class="ext-progress">${label ? html`<span>${label}</span>` : ""}<progress value="${now}" max="${top || 1}"${raw(attr("aria-label", label || null))}></progress><span class="ext-progress-value">${text ?? `${now} / ${top}`}</span></div>`;
}

export function checklist(items, { action, label, checked, value }) {
  if (typeof action !== "string") throw new Error("a checklist needs an action");
  return html`<ul class="ext-checklist">${(items || []).map((item) =>
    html`<li><label><input type="checkbox" data-action="${action}" data-value="${value ? value(item) : item.id}"${raw(attr("checked", !!checked(item)))}><span>${label(item)}</span></label></li>`)}</ul>`;
}

export function noteLink(id, title) {
  return html`<button type="button" class="ext-note" data-note="${id}">${title || "Untitled"}</button>`;
}

// The notes that refer to one of the extension's records. The app fills the
// list in, so the extension needs no scope and never sees the notes.
// `noteAction` adds a button to each note's row, which sends its action with
// that one note's title and date.
export function mentions(recordId, { empty = "No notes mention this yet", noteAction = null } = {}) {
  const action = noteAction && typeof noteAction.action === "string" ? noteAction : null;
  return html`<div class="ext-mentions" data-mentions="${recordId}" data-empty="${empty}"${raw(attr("data-note-action", action?.action))}${raw(attr("data-note-action-label", action && String(action.label || "")))}></div>`;
}

// Where the AI's waiting changes to a collection show on one record's page.
// The app draws them among the entries in `content`, so the extension never
// sees one and can't accept it.
export function suggestions(content, { collection, record, owner, kind, date, time, text, refs, at } = {}) {
  if (!collection || !record || !owner) throw new Error("ui.suggestions needs a collection, a record and an owner field");
  return html`<div data-suggestions="${JSON.stringify({ collection, record, owner, kind, date, time, text, refs, at })}">${content}</div>`;
}

// A part of a page that the app draws and whose buttons only the app
// answers, so the extension needs no scope to change what it shows.
/** @param {"tasks" | "goal-step" | "goal-keeper" | "facts"} kind @param {string | string[]} value */
export function part(kind, value) {
  return html`<div class="ext-part" data-app-part="${JSON.stringify({ kind, value })}"></div>`;
}

// A button that opens the record's History in Activity: who changed it and
// when. The app checks the record is the extension's own, so it needs no
// scope and the extension never sees the changes.
export function history(recordId, { label = "History" } = {}) {
  return html`<span class="ext-history" data-history="${recordId}">${label}</span>`;
}

// The changes agents, workflows and MCP clients made to a note, task or
// event, and the ones waiting. The app fills the list in only when the
// extension may read that kind of record, and the extension never sees it.
export function marks(recordId, { kind = "", empty = "" } = {}) {
  return html`<div class="ext-marks" data-marks="${recordId}"${raw(attr("data-marks-kind", kind || null))} data-empty="${empty}"></div>`;
}

export function image(handle, { alt = "", round = false, size = 0 } = {}) {
  if (!handle) return html``;
  const px = Math.round(Number(size));
  return html`<span class="ext-image${round ? " round" : ""}" data-image="${handle}" data-alt="${alt}"${raw(attr("data-image-size", px > 0 ? px : null))}></span>`;
}

export function imageInput(name, { label = "Choose a photo", original = false } = {}) {
  return html`<label class="ext-image-input"><input type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-image-input${raw(original ? " data-image-original" : "")}><input type="hidden" name="${name}"><span class="btn">${label}</span></label>`;
}

// A row of tabs, each going to a path of the view; `current` is the path
// of the tab shown. The app's own Tabs (ui/tabs.tsx) has the same markup. The
// frame fills the More menu with the tabs that don't fit.
export function tabs(items, current, { label = "Sections", panel = "" } = {}) {
  if (!Array.isArray(items)) throw new Error("ui.tabs needs a list of { label, go }");
  const chosen = items.findIndex((t) => (t.go ?? "") === (current ?? ""));
  const stop = chosen < 0 ? items.findIndex((t) => !t.disabled) : chosen;
  const tab = (t, i) => html`<button type="button" role="tab" data-go="${t.go ?? ""}" aria-selected="${String(i === chosen)}" tabindex="${i === stop ? 0 : -1}"${raw(attr("aria-controls", panel || null) + attr("disabled", !!t.disabled))}>${t.icon ? html`<span class="ext-icon tab-icon" data-icon="${t.icon}"></span>` : ""}<span data-bold="${t.label}"><span class="tab-label">${t.label}</span></span>${t.count ? html` <span class="count">${t.count}</span>` : ""}</button>`;
  return html`<div class="tab-row"><div role="tablist" aria-label="${label}">${items.map(tab)}</div><details class="ext-more tab-more" hidden><summary>More</summary><div class="ext-more-items"></div></details></div>`;
}

export function confirmButton({ label, action, value, message, body, confirm, danger = false, small = false }) {
  if (typeof action !== "string") throw new Error("a confirm button needs an action");
  return html`<button type="button" class="${danger ? "btn-danger" : "btn"}${small ? " small" : ""}" data-action="${action}"${raw(attr("data-value", value) + attr("data-confirm", message || `${label}?`) + attr("data-confirm-body", body) + attr("data-confirm-label", confirm || label))}>${label}</button>`;
}

// Pane sizes -------------------------------------------------------------------

const SIZES = ["compact", "medium"];

// What a button does: run a view action, open a view path, run a command
// (the one a widget can use), copy the text in `copy`, open the address in
// `url`, or with `ask: true` ask the app's AI about the record marked by the
// closest `data-record` around the button. `key` makes it a keyboard shortcut.
function doing(a, { key = true } = {}) {
  if (!a || typeof a.label !== "string" || !a.label) throw new Error("a button needs a label");
  const ways = [a.action, a.go, a.command, a.export, a.copy, a.url].filter((v) => typeof v === "string").length + (a.ask === true ? 1 : 0);
  if (ways !== 1) throw new Error(`"${a.label}" needs exactly one of action, go, command, export, copy, url or ask`);
  const copies = typeof a.copy === "string";
  return attr("data-action", copies ? `${COPY}::text` : a.action) + attr("data-value", copies ? a.copy : a.value) + attr("data-go", a.go) + attr("data-command", a.command) + attr("data-export", a.export) + attr("data-url", a.url) + attr("data-ask", a.ask === true)
    + attr("data-key", key ? a.key : null) + attr("data-confirm", a.confirm)
    + (a.confirm ? attr("data-confirm-body", a.body) + attr("data-confirm-label", a.label) + attr("data-confirm-danger", a.danger === true) : "");
}

function buttonClass(a) {
  return a.danger ? "btn-danger" : a.primary ? "btn-primary" : "btn";
}

export function adaptiveButton(a) {
  const iconOnly = a.iconOnly ?? "compact";
  if (iconOnly !== "never" && !SIZES.includes(iconOnly)) throw new Error("iconOnly is compact, medium or never");
  if (!a.icon) throw new Error("an adaptive button needs an icon");
  return html`<button type="button" class="${buttonClass(a)} small ext-adaptive" aria-label="${a.label}" title="${a.title || a.label}"${raw(doing(a) + attr("data-icon-only", iconOnly === "never" ? null : iconOnly))}><span class="ext-icon" data-icon="${a.icon}"></span><span class="ext-label">${a.label}</span></button>`;
}

// A row of buttons that fits its pane, laid out like the app's topbars:
// outlined secondary buttons, then the "More" menu, then the primary action.
// At its `collapse` size (compact by default) and smaller an action moves
// into the menu ("always" keeps it there), and one with an icon that
// collapses at compact or never shows only the icon at medium. The app's
// stylesheet picks what shows from the pane's size, so the row adapts
// without the extension rendering again.
export function overflowMenu(actions, { label = "More actions" } = {}) {
  const list = actions || [];
  const collapseOf = (a) => {
    const at = a.collapse ?? "compact";
    if (at !== "never" && at !== "always" && !SIZES.includes(at)) throw new Error("collapse is compact, medium, always or never");
    return a.primary ? "never" : at;
  };
  const button = (a) => {
    // Every create action is the plus and "New <thing>", as in the app's headers.
    if (!a.icon && /^New\b/.test(a.label)) a = { ...a, icon: "plus" };
    const at = collapseOf(a);
    const collapse = attr("data-collapse", at === "never" ? null : at);
    if (!a.icon) return html`<button type="button" class="${buttonClass(a)} small"${raw(doing(a) + collapse)}>${a.label}</button>`;
    const iconOnly = a.primary ? "compact" : at === "never" || at === "compact" ? "medium" : null;
    return html`<button type="button" class="${buttonClass(a)} small ext-adaptive" aria-label="${a.label}" title="${a.title || a.label}"${raw(doing(a) + collapse + attr("data-icon-only", iconOnly))}><span class="ext-icon" data-icon="${a.icon}"></span><span class="ext-label">${a.label}</span></button>`;
  };
  const folding = list.filter((a) => collapseOf(a) !== "never");
  const menu = folding.length ? moreMenu(folding, label, collapseOf) : "";
  return html`<div class="ext-overflow">${list.filter((a) => !a.primary).map(button)}${menu}${list.filter((a) => a.primary).map(button)}</div>`;
}

// Icons for menu items that name none, so every item in a menu has one.
const MENU_ICONS = [[/^(edit|rename)\b/i, "pencil"], [/^(delete|remove)\b/i, "trash"], [/^(archive|unarchive)\b/i, "archive"],
  [/^(favorite|unfavorite|star)\b/i, "star"], [/^share\b/i, "share"], [/^download\b/i, "download"], [/^(open|view)\b/i, "file"],
  [/^(add|new)\b/i, "plus"], [/^ask\b/i, "search"], [/^(settings|options)\b/i, "settings"]];
const menuIcon = (a) => a.icon || (MENU_ICONS.find(([re]) => re.test(a.label)) || [])[1] || "";

// The ⋯ button and the menu it opens. Each item has an icon (an empty slot
// keeps the labels in line when none fits), and a danger item is red.
function moreMenu(actions, label, collapseOf = () => "always") {
  return html`<details class="ext-more"><summary class="btn small ext-more-button" aria-label="${label}" title="${label}"><span class="ext-icon" data-icon="more"></span></summary><div class="ext-more-items" role="group" aria-label="${label}">${actions.map((a) =>
    html`<button type="button" data-collapse="${collapseOf(a)}"${raw(attr("class", a.danger ? "ext-danger" : null) + doing(a, { key: false }))}><span class="ext-icon" data-icon="${menuIcon(a)}"></span>${a.label}</button>`)}</div></details>`;
}

// The ⋯ menu at the end of a list row marked `data-record`. Right-clicking
// the row opens the same items in the app's menu, after Open when the row
// has a data-go button of its own. A row action acts on a record other than
// the page's, so give each one the record's id as its `value`.
/** @param {Array<{ label: string, icon?: string, action?: string, go?: string, url?: string, ask?: boolean, value?: string, danger?: boolean, confirm?: string, body?: string }>} actions */
export function rowMenu(actions, { label = "More actions" } = {}) {
  const list = (actions || []).filter(Boolean);
  return list.length ? html`<div class="ext-row-menu">${moreMenu(list, label)}</div>` : "";
}

// Right-click actions for a record marked `data-record` that shows no ⋯
// button, such as a card or a calendar entry: the app's menu offers them,
// after Open, and nothing shows on the page. Put it inside the record.
/** @param {Array<{ label: string, icon?: string, action?: string, go?: string, url?: string, ask?: boolean, value?: string, danger?: boolean, confirm?: string, body?: string }>} actions */
export function contextMenu(actions) {
  const list = (actions || []).filter(Boolean);
  return list.length ? html`<div class="ext-context-items" hidden>${list.map((a) =>
    html`<button type="button" tabindex="-1"${raw(attr("class", a.danger ? "ext-danger" : null) + doing(a, { key: false }))}><span class="ext-icon" data-icon="${menuIcon(a)}"></span>${a.label}</button>`)}</div>` : "";
}

// Record pages and forms -----------------------------------------------------

function initials(name) {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return letters.map((w) => [...w][0] || "").join("").toUpperCase();
}

// A photo, with the initials underneath for when it cannot be opened.
export function avatar({ image: handle, name } = {}, { size = "large" } = {}) {
  const px = { small: 26, medium: 32, large: 56 }[size] || 56;
  return html`<span class="ext-avatar ${size}" aria-hidden="true">${initials(name)}${handle ? image(handle, { round: true, size: px }) : ""}</span>`;
}

function backLink(back) {
  if (!back) return "";
  if (typeof back.label !== "string") throw new Error("back needs a label and the path it goes to");
  return html`<button type="button" class="ext-back" data-go="${back.go ?? ""}" data-key="Escape"><span>${back.label}</span></button>`;
}

// What a list or page shows with nothing in it: one quiet line, as the app's
// EmptyState size="line". It may end in one link, such as Clear filters. A
// create action belongs in the view's header.
export function emptyState(text, { label, go, action, value } = {}) {
  const button = label == null ? ""
    : go != null ? html`<button type="button" class="link" data-go="${go}">${label}</button>`
    : html`<button type="button" class="link" data-action="${action}"${raw(attr("data-value", value))}>${label}</button>`;
  return html`<div class="ext-empty"><p>${text}</p>${button}</div>`;
}

// The header of one record's page: back link, title, and its actions. A
// record page's one filled button is a primary "New <thing>", as in the app's
// headers; any other primary action, such as Edit, is outlined and stays in
// the row, and the rest go in More. Toggles, such as Favorite, are icons that look
// pressed while on.
export function recordHeader({ back, title, subtitle, media, record, toggles = [], actions = [] } = {}) {
  const toggle = (t) => {
    if (!t.icon) throw new Error("a toggle needs an icon");
    return html`<button type="button" class="btn-quiet small ext-toggle-icon" aria-pressed="${t.on ? "true" : "false"}" aria-label="${t.label}" title="${t.title || t.label}"${raw(doing(t))}><span class="ext-icon" data-icon="${t.icon}"></span></button>`;
  };
  const shown = (actions || []).map((a) => {
    const kept = a.primary || a.collapse === "never";
    return { ...a, primary: !!a.primary && /^New\b/.test(a.label), collapse: kept ? "never" : a.collapse ?? "always" };
  });
  const menu = shown.length ? overflowMenu(shown, { label: "More actions" }) : "";
  return html`${backLink(back)}<header class="ext-record-head"${raw(attr("data-record", record))}>${media ? avatar(media) : ""}<div class="ext-record-title"><h1>${title}</h1>${subtitle ? html`<p class="muted">${subtitle}</p>` : ""}</div><div class="actions">${(toggles || []).map(toggle)}${menu}</div></header>`;
}

// A heading with at most one quiet action at the end of its row.
export function section(title, body, { action, toggle, count } = {}) {
  if (action && toggle) throw new Error(`"${title}" can have an action or a toggle, not both`);
  const button = action
    ? html`<button type="button" class="btn-quiet small ext-section-action"${raw(doing(action))}>${action.icon ? html`<span class="ext-icon" data-icon="${action.icon}"></span>` : ""}${action.label}</button>`
    : toggle
      ? html`<button type="button" class="ext-switch" role="switch" aria-checked="${toggle.on ? "true" : "false"}" aria-label="${title}"${raw(doing(toggle))}><span class="ext-switch-thumb"></span></button>`
      : "";
  return html`<section class="section ext-section"><div class="ext-section-head"><h2>${title}${count ? html` <span class="count">${count}</span>` : ""}</h2>${button}</div>${body ?? ""}</section>`;
}

// One labelled field with its error under it.
export function labelledField(label, input, { error, required = false, hint } = {}) {
  return html`<label class="ext-field${error ? " invalid" : ""}"><span>${label}${required ? html` <abbr title="required">*</abbr>` : ""}</span>${input}${hint ? html`<small>${hint}</small>` : ""}${error ? html`<small class="ext-field-error" role="alert">${error}</small>` : ""}</label>`;
}

export function fieldRow(...fields) {
  return html`<div class="ext-row">${fields}</div>`;
}

// One of several rows of the same kind, such as a person's phone numbers.
export function repeatRow(content, { remove } = {}) {
  const button = remove ? html`<button type="button" class="btn-quiet small ext-repeat-remove" aria-label="${remove.label || "Remove"}" title="${remove.label || "Remove"}"${raw(doing({ label: remove.label || "Remove", ...remove }))}><span class="ext-icon" data-icon="x"></span></button>` : "";
  return html`<div class="ext-repeat">${content}${button}</div>`;
}

function formFields(fields) {
  if (!Array.isArray(fields)) return fields ?? "";
  return fields.map((g) => (g && g.title
    ? html`<fieldset class="ext-form-group"><legend>${g.title}</legend>${g.html ?? ""}</fieldset>`
    : html`${g && g.html !== undefined ? g.html : g}`));
}

// The actions of a form: Cancel, then Save, the screen's one filled button.
// Save is always enabled, and leaving a changed form asks first.
function formActions({ submit = "Save", cancel }) {
  return html`<div class="actions">${cancel != null ? html`<button type="button" class="btn small" data-go="${cancel}">Cancel</button>` : ""}<button type="submit" class="btn-primary small" data-save>${submit}</button></div>`;
}

// data-guard="ready" lets a form filled in for the person save as it is.
const guard = (ready) => raw(ready ? ' data-guard="ready"' : " data-guard");

// A whole page that edits one record.
export function formPage({ back, title, action = "save", fields, submit = "Save", cancel, error, confirm, ready = false, novalidate = false } = {}) {
  return html`${backLink(back)}<form class="ext-form ext-form-page" data-action="${action}"${guard(ready)}${raw(attr("data-confirm", confirm) + attr("novalidate", novalidate))}><header class="ext-form-head"><h1>${title}</h1>${formActions({ submit, cancel: cancel ?? (back ? back.go ?? "" : null) })}</header>${error ? html`<div class="ext-error" role="alert">${error}</div>` : ""}${formFields(fields)}</form>`;
}

// A short form that opens in place, such as one that adds a gift.
// `error`: why the last save failed, shown above its buttons.
export function inlineForm(fields, { action = "save", submit = "Save", cancel, ready = false, error } = {}) {
  const close = cancel ? html`<button type="button" class="btn small"${raw(doing({ label: "Cancel", ...cancel }))}>Cancel</button>` : "";
  const problem = error ? html`<div class="ext-error" role="alert">${error}</div>` : "";
  return html`<form class="ext-form ext-inline-form" data-action="${action}"${guard(ready)}>${formFields(fields)}${problem}<div class="actions">${close}<button type="submit" class="btn-primary small" data-save>${submit}</button></div></form>`;
}

// A field that saves itself a second after typing stops, and on leaving it.
// It shows "Saving…" only when a save takes a while, and an error with
// Retry when one fails; a saved field looks like any other.
/** @param {string} name @param {string | null | undefined} value @param {{ action: string, multiline?: boolean, placeholder?: string, label?: string, rows?: number, maxLength?: number, id?: string }} options */
export function autosave(name, value, { action, multiline = false, placeholder = "", label, rows = 6, maxLength, id } = {}) {
  if (typeof action !== "string") throw new Error("an autosave field needs an action");
  const extra = raw(attr("id", id) + attr("maxlength", maxLength) + attr("placeholder", placeholder) + attr("aria-label", label));
  const input = multiline
    ? html`<textarea name="${name}" rows="${rows}" data-autosave="${action}"${extra}>${value ?? ""}</textarea>`
    : html`<input type="text" name="${name}" value="${value ?? ""}" data-autosave="${action}"${extra}>`;
  return html`<div class="ext-autosave">${input}<span class="ext-save-state" aria-live="polite"></span></div>`;
}

// Free text written as in a note: a quiet label over a borderless field that
// grows with its text and saves itself as ui.autosave does.
/** @param {string} name @param {string | null | undefined} value @param {{ action: string, label: string, placeholder?: string, maxLength?: number }} options */
export function writingField(name, value, { action, label, placeholder = "", maxLength } = {}) {
  if (typeof label !== "string" || !label) throw new Error("a writing field needs a label");
  const id = `ext-writing-${String(name).replace(/[^\w-]/g, "-")}`;
  return html`<div class="ext-writing"><label class="ext-writing-label" for="${id}">${label}</label>${autosave(name, value, { action, multiline: true, placeholder, rows: 1, maxLength, id })}</div>`;
}

export function sortable(items, { action, value, label }) {
  if (typeof action !== "string") throw new Error("a sortable list needs an action");
  return html`<ol class="ext-sortable" data-reorder="${action}">${(items || []).map((item) =>
    html`<li data-value="${value ? value(item) : item.id}"><span class="ext-grip" aria-hidden="true"></span><span class="ext-sortable-text">${label(item)}</span></li>`)}</ol>`;
}

const CHART_TYPES = ["bar", "line", "spark"];
const CHART_POINTS = 120;

export function chart({ type = "bar", data, label = "", format }) {
  if (!CHART_TYPES.includes(type)) throw new Error(`a chart type is one of ${CHART_TYPES.join(", ")}`);
  const points = (data || []).slice(0, CHART_POINTS).map((d, i) => (typeof d === "number" ? [String(i + 1), d] : [String(d.label ?? i + 1), Number(d.value)])).filter(([, v]) => Number.isFinite(v));
  const show = (v) => (typeof format === "function" ? String(format(v)) : String(v));
  // The table is what screen readers read and what shows if the app cannot draw.
  const caption = label && type !== "spark" ? html`<figcaption>${label}</figcaption>` : "";
  const rows = points.map(([l, v]) => html`<tr><th>${l}</th><td>${show(v)}</td></tr>`);
  const axis = typeof format === "function" && type !== "spark" && points.length ? JSON.stringify(axisEnds(points.map(([, v]) => v)).map(show)) : null;
  return html`<figure class="ext-chart" data-chart="${type}" data-points="${JSON.stringify(points.map(([l, v]) => [l, v, show(v)]))}"${raw(attr("data-axis", axis) + attr("aria-label", label || null))}>${caption}<table class="ext-sr"><tbody>${rows}</tbody></table></figure>`;
}

// Lists ------------------------------------------------------------------------

// Text as search compares it: lower case, without Latin accents. Marks of
// other scripts stay, since they change the letter.
const folded = (value) => String(value ?? "").normalize("NFD").replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, "$1").normalize("NFC").toLowerCase();

// A search box, sort menu and filter menus for a list of records. The state
// lives in the extension for as long as it runs, like any module variable.
function createList(def) {
  if (!def || typeof def !== "object") throw new Error("a list needs a definition");
  const id = controlId(def.id, "a list");
  const sorts = Array.isArray(def.sorts) ? def.sorts : [];
  const filters = Array.isArray(def.filters) ? def.filters : [];
  for (const s of sorts) if (!s || typeof s.id !== "string" || typeof s.key !== "function") throw new Error("a sort needs an id and a key function");
  for (const f of filters) if (!f || typeof f.id !== "string" || typeof f.match !== "function") throw new Error("a filter needs an id and a match function");
  const pageSize = Number.isInteger(def.pageSize) && def.pageSize > 0 ? def.pageSize : 0;
  const text = typeof def.text === "function" ? def.text : (item) => strings(item && item.data);
  const state = { search: "", sort: sorts[0] ? sorts[0].id : "", filters: {}, pages: 1 };
  const action = (what) => `${LIST}:${id}:${what}`;

  function act(what, data) {
    const value = String(data.value ?? data.query ?? "").trim();
    if (what === "more") { state.pages++; return; }
    state.pages = 1;
    if (what === "search") state.search = value;
    else if (what === "sort" && sorts.some((s) => s.id === value)) state.sort = value;
    else if (what === "clear") { state.search = ""; state.filters = {}; }
    else if (what.startsWith("filter-")) {
      const filterId = what.slice(7);
      if (filters.some((f) => f.id === filterId)) {
        if (value) state.filters[filterId] = value;
        else delete state.filters[filterId];
      }
    }
  }

  function compare(sort) {
    const dir = sort.desc ? -1 : 1;
    return (a, b) => {
      const x = sort.key(a);
      const y = sort.key(b);
      // Items without a value go last whichever way the sort runs.
      if (x == null || x === "") return y == null || y === "" ? 0 : 1;
      if (y == null || y === "") return -1;
      if (typeof x === "string" && typeof y === "string") return dir * x.localeCompare(y, undefined, { sensitivity: "base", numeric: true });
      return dir * (x < y ? -1 : x > y ? 1 : 0);
    };
  }

  // `count` is how many records the collection holds, when `items` is only
  // some of them.
  function apply(items, { count } = {}) {
    const all = Array.isArray(items) ? items : [];
    const needle = folded(state.search);
    let out = all.filter((item) => filters.every((f) => !state.filters[f.id] || f.match(item, state.filters[f.id])));
    if (needle) out = out.filter((item) => text(item).some((t) => folded(t).includes(needle)));
    const sort = sorts.find((s) => s.id === state.sort);
    if (sort) out = out.slice().sort(compare(sort));
    const filtered = Object.keys(state.filters).length > 0;
    const active = !!needle || filtered;
    const total = out.length;
    const shown = pageSize ? out.slice(0, state.pages * pageSize) : out;
    const left = total - shown.length;
    const more = left > 0 ? html`<button type="button" class="btn ext-more" data-action="${action("more")}">Show ${Math.min(left, pageSize)} more of ${left}</button>` : new Html("");
    return { items: shown, total, active, toolbar: toolbar(all, count ?? all.length, filtered, total), more };
  }

  function toolbar(all, count, filtered, total) {
    if (!count) return new Html("");
    const placeholder = def.placeholder || "Search";
    const select = (what, label, options, current) =>
      html`<select data-action="${action(what)}" aria-label="${label}">${options.map((o) => html`<option value="${o.value}"${raw(attr("selected", String(o.value) === current))}>${o.label}</option>`)}</select>`;
    const menusInUse = filtered || (sorts.length > 0 && state.sort !== sorts[0].id);
    const menus = count >= MENUS_FROM || menusInUse;
    const filterMenus = !menus ? "" : filters.map((f) => {
      const options = typeof f.options === "function" ? f.options(all) : f.options || [];
      if (!options.length && !state.filters[f.id]) return "";
      const list = options.map((o) => (typeof o === "string" ? { value: o, label: o } : o));
      return select(`filter-${f.id}`, f.label || f.id, [{ value: "", label: f.all || `Any ${String(f.label || f.id).toLowerCase()}` }, ...list], state.filters[f.id] || "");
    });
    const sortMenu = menus && sorts.length > 1 ? select("sort", "Sort by", sorts.map((s) => ({ value: s.id, label: s.label || s.id })), state.sort) : "";
    // Only for a filter: a button that came and went with the search text
    // would move the list on a phone. With no matches, the line that says so
    // has the Clear button.
    const clear = filtered && total ? html`<button type="button" class="btn small" data-action="${action("clear")}">Clear</button>` : "";
    // Read out by the frame as the list changes.
    const results = state.search || filtered ? `${total || "No"} result${total === 1 ? "" : "s"}` : null;
    return html`<div class="ext-toolbar"${raw(attr("data-results", results))}><form class="ext-search" data-action="${action("search")}" role="search"><span class="ext-icon" data-icon="search"></span><input type="search" name="query" data-refresh="search" data-key="/" value="${state.search}" placeholder="${placeholder}" aria-label="${placeholder}"></form>${filterMenus}${sortMenu}${clear}</div>`;
  }

  const api = Object.freeze({
    apply,
    get search() { return state.search; },
    get sort() { return state.sort; },
    filter(filterId) { return state.filters[filterId] || ""; },
    clearAction: action("clear")
  });
  // What takes the list's place when its search and filters match nothing, as
  // NothingMatches does in the app (ui/empty-state.tsx).
  function nothing() {
    const filtered = Object.keys(state.filters).length > 0;
    if (!state.search && !filtered) return null;
    const text = state.search ? `Nothing matches “${state.search}”${filtered ? " with these filters" : ""}` : "Nothing matches these filters";
    return html`<div class="empty empty-line">${text}${state.search ? "" : html`<button type="button" class="link" data-action="${action("clear")}">Clear filters</button>`}</div>`;
  }
  return { id, act, api, nothing };
}

// Tables -----------------------------------------------------------------------

function createTable(id) {
  const state = { sort: "", desc: false };
  return {
    act(what, data) {
      if (what !== "sort") return;
      const column = String(data.value ?? "");
      if (state.sort === column) state.desc = !state.desc;
      else { state.sort = column; state.desc = false; }
    },
    render(items, { columns, row, record, empty = "Nothing here yet" }) {
      if (!Array.isArray(columns) || !columns.length) throw new Error("a table needs columns");
      const value = (column, item) => (typeof column.value === "function" ? column.value(item) : item && item.data ? item.data[column.id] : undefined);
      let rows = Array.isArray(items) ? items.slice() : [];
      const sorted = columns.find((c) => c.id === state.sort);
      if (id && sorted) {
        const dir = state.desc ? -1 : 1;
        rows.sort((a, b) => {
          const x = value(sorted, a);
          const y = value(sorted, b);
          if (x == null || x === "") return y == null || y === "" ? 0 : 1;
          if (y == null || y === "") return -1;
          if (typeof x === "string" && typeof y === "string") return dir * x.localeCompare(y, undefined, { sensitivity: "base", numeric: true });
          return dir * (x < y ? -1 : x > y ? 1 : 0);
        });
      }
      if (!rows.length) return html`<p class="ext-empty">${empty}</p>`;
      const head = columns.map((c) => {
        const sortable = id && c.sort !== false;
        const aria = state.sort === c.id ? (state.desc ? "descending" : "ascending") : null;
        const label = c.label ?? humanize(c.id);
        return html`<th${raw(attr("aria-sort", aria) + attr("class", c.align === "end" ? "end" : null))}>${sortable ? html`<button type="button" data-action="${`${TABLE}:${id}:sort`}" data-value="${c.id}">${label}</button>` : label}</th>`;
      });
      const body = rows.map((item) => {
        const go = typeof row === "function" ? row(item) : null;
        const cells = columns.map((c, i) => {
          const content = typeof c.html === "function" ? c.html(item) : value(c, item);
          const inner = i === 0 && go != null ? html`<button type="button" class="link" data-go="${go}">${content}</button>` : content;
          return html`<td${raw(attr("class", c.align === "end" ? "end" : null))}>${inner}</td>`;
        });
        return html`<tr${raw(attr("data-go", go) + attr("data-record", typeof record === "function" ? record(item) : null))}>${cells}</tr>`;
      });
      return html`<div class="ext-table"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
    }
  };
}

// The UI namespace ------------------------------------------------------------

// `call` reaches the host as any method does; `collections` maps each
// collection the manifest declares to its schema; `registerView` is
// aquamarine.views.register; `registerStyle` sends `ui.style` to the host.
export function createUi({ call, collections = {}, registerView, registerStyle = () => {} }) {
  const lists = new Map();
  const tables = new Map();
  const cruds = new Map();
  const undos = new Map();
  let undoSeq = 0;

  // A toast's `undo` that runs `fn` once, with what it answers used as the
  // action's result.
  function undo(fn, { label } = {}) {
    if (typeof fn !== "function") throw new Error("ui.undo takes a function");
    const key = String(++undoSeq);
    undos.set(key, fn);
    if (undos.size > UNDO_KEPT) undos.delete(undos.keys().next().value);
    return label ? { action: `${UNDO}:${key}:run`, label } : { action: `${UNDO}:${key}:run` };
  }

  function runUndo(key) {
    const fn = undos.get(key);
    if (!fn) return;
    undos.delete(key);
    return fn();
  }

  const schemaOf = (ref) => {
    if (typeof ref === "string") {
      if (!Object.hasOwn(collections, ref)) throw new Error(`the manifest declares no collection ${JSON.stringify(ref)}`);
      return collections[ref];
    }
    if (ref && typeof ref === "object") return ref;
    throw new Error("pass a collection name or a JSON Schema");
  };

  // Runs a builder's action. Answers false when the name is not a builder's.
  function act(name, data, ctx) {
    const [kind, id, what] = String(name).split(":");
    if (kind === LIST && lists.has(id)) return { handled: true, value: lists.get(id).act(what, data || {}) };
    if (kind === TABLE && tables.has(id)) return { handled: true, value: tables.get(id).act(what, data || {}) };
    if (kind === CRUD && cruds.has(id)) return { handled: true, value: cruds.get(id)(what, data || {}, ctx || {}) };
    if (kind === UNDO && what === "run") return { handled: true, value: runUndo(id) };
    if (kind === COPY && what === "text") return { handled: true, value: call("clipboard.write", [String((data && data.value) ?? "")]) };
    return { handled: false };
  }

  function list(def) {
    const control = createList(def);
    if (lists.has(control.id)) throw new Error(`a list called ${control.id} already exists`);
    lists.set(control.id, control);
    return control.api;
  }

  // With the clear action of a list that is searched or filtered, the list
  // words it, so extensions written before `nothing` read the same.
  function empty(text, options = {}) {
    const [kind, id, what] = String(options.action).split(":");
    return (kind === LIST && what === "clear" && lists.get(id)?.nothing()) || emptyState(text, options);
  }

  function table(items, opts = {}) {
    const id = opts.id == null ? null : controlId(opts.id, "a table");
    let control = id ? tables.get(id) : null;
    if (!control) { control = createTable(id); if (id) tables.set(id, control); }
    return control.render(items, opts);
  }

  function crud(def) {
    if (!def || typeof def !== "object") throw new Error("ui.crud needs a definition");
    const id = controlId(def.id, "a crud view");
    const collection = def.collection;
    if (typeof collection !== "string") throw new Error("ui.crud needs the name of a collection");
    // `tags: true` edits the record's workspace tags as one more field.
    const tagged = def.tags === true;
    const declared = schemaOf(collection);
    const schema = tagged ? { ...declared, properties: { ...((declared && declared.properties) || {}), tags: { type: "array", items: { type: "string" }, "x-input": "tags", title: "Tags" } } } : declared;
    const valuesOf = (record) => (tagged ? { ...record.data, tags: record.tags || [] } : record.data);
    const split = (values) => {
      if (!tagged) return [values, undefined];
      const { tags, ...data } = values;
      return [data, { tags: tags || [] }];
    };
    // `base` puts the crud's paths under one part of another view's routes.
    const base = typeof def.base === "string" ? def.base.replace(/^\/+|\/+$/g, "") : "";
    const at = (p) => (base ? (p ? `${base}/${p}` : base) : p);
    const local = (p) => (base && (p === base || p.startsWith(`${base}/`)) ? p.slice(base.length + 1) : p);
    const one = def.singular || "item";
    const title = typeof def.title === "function" ? def.title : (r) => r.data.name ?? r.data.title ?? "Untitled";
    const subtitle = typeof def.subtitle === "function" ? def.subtitle : null;
    const control = list({ id, placeholder: def.placeholder || `Search ${String(def.name).toLowerCase()}`, sorts: def.sorts, filters: def.filters, text: def.text, pageSize: def.pageSize ?? 50 });
    const formFields = tagged && Array.isArray(def.fields) ? [...def.fields, "tags"] : def.fields;
    // What the person typed when a save failed, keyed by the form's path.
    const drafts = new Map();
    const own = (what) => `${CRUD}:${id}:${what}`;

    // `views` lists the ways the records can show, the first by default;
    // each other one is the path `as-<kind>`.
    const kinds = Array.isArray(def.views) && def.views.length ? def.views : [Array.isArray(def.columns) ? "table" : "list"];
    for (const k of kinds) if (!CRUD_VIEWS[k]) throw new Error(`ui.crud views are ${Object.keys(CRUD_VIEWS).join(", ")}, not ${JSON.stringify(k)}`);
    const fields = fieldsOf(schema);
    const fieldNamed = (key) => fields.find((f) => f.id === key) || null;
    const groupField = def.group != null ? fieldNamed(def.group) : fields.find((f) => f.type === "choice" || f.type === "boolean") || null;
    if (kinds.includes("board") && !groupField) throw new Error("a ui.crud board needs `group`, a field with choices or a checkbox");
    const pictureField = def.image != null ? fieldNamed(def.image) : fields.find((f) => f.type === "image") || null;
    const get = (record, key) => valuesOf(record)[key];
    const pathOf = (kind) => at(kind === kinds[0] ? "" : `as-${kind}`);
    const kindToggle = (current) => (kinds.length < 2 ? "" : html`<div class="ext-toggle" role="group" aria-label="Show as">${kinds.map((k) => html`<button type="button" data-go="${pathOf(k)}" aria-pressed="${k === current ? "true" : "false"}">${CRUD_VIEWS[k]}</button>`)}</div>`);

    const facts = (record) => {
      const values = valuesOf(record);
      const rows = propertiesOf(schema, formFields).map(([key, prop]) => {
        const v = values[key];
        if (v == null || v === "" || (Array.isArray(v) && !v.length)) return "";
        const kind = fieldKind(prop);
        if (kind === "hidden") return "";
        const shown = kind === "checkbox" ? (v ? "Yes" : "No")
          : kind === "date" || kind === "datetime" ? formatDate(v)
          : kind === "note" ? noteLink(v, "Open page")
          : kind === "image" ? image(v, { alt: prop.title || humanize(key) })
          : kind === "records" ? v.map((ref) => recordLink(ref))
          : kind === "select" ? optionLabel(prop, v)
          : kind === "checkboxes" ? v.map((x) => optionLabel(prop.items, x)).join(", ")
          : tagged && key === "tags" ? v.map((t) => tag(t))
          : Array.isArray(v) ? v.join(", ") : v;
        return html`<dt>${prop.title || humanize(key)}</dt><dd>${shown}</dd>`;
      });
      return html`<dl class="ext-facts-list">${rows}</dl>`;
    };

    // Every record, a page at a time, so search and sorting see all of them.
    async function allRecords() {
      const out = [];
      for (let offset = 0; offset < MAX_RECORDS; offset += PAGE) {
        const page = await call("records.list", [collection, { limit: PAGE, offset }]);
        out.push(...page);
        if (page.length < PAGE) break;
      }
      return out;
    }

    const row = (r) => html`<li data-record="${collection}/${r.id}"><button type="button" data-go="${at(r.id)}"><span class="ext-item-text"><strong>${title(r)}</strong>${subtitle ? html`<span class="muted">${subtitle(r)}</span>` : ""}</span></button></li>`;
    const columns = () => Array.isArray(def.columns) ? def.columns : [
      { id: "__title", label: "Name", value: title },
      ...fields.filter((f) => f.type !== "image" && f.type !== "note" && (typeof def.title === "function" || (f.id !== "name" && f.id !== "title"))).slice(0, 4).map((f) => ({ id: f.id, label: f.label, value: (r) => valueText(f, get(r, f.id)), align: f.type === "number" ? "end" : undefined }))
    ];

    function body(kind, items) {
      if (kind === "table") return table(items, { id, columns: columns(), row: (r) => at(r.id), record: (r) => `${collection}/${r.id}` });
      if (kind === "board") {
        const groups = groupItems(items, groupField, get);
        return html`<div class="ext-board">${groups.map((g) => html`<section class="ext-board-col" aria-label="${g.label}, ${g.items.length}"><h2>${g.label} <span class="count">${g.items.length}</span></h2><ul class="ext-rows">${g.items.map(row)}</ul></section>`)}</div>`;
      }
      if (kind === "gallery") {
        return html`<ul class="ext-gallery">${items.map((r) => html`<li data-record="${collection}/${r.id}"><button type="button" data-go="${at(r.id)}">${pictureField ? image(get(r, pictureField.id), { size: 360 }) : ""}<strong>${title(r)}</strong>${subtitle ? html`<span class="muted">${subtitle(r)}</span>` : ""}</button></li>`)}</ul>`;
      }
      return html`<ul class="ext-rows">${items.map(row)}</ul>`;
    }

    // `under` is the holding view's heading and tabs: { title, tabs, panel }.
    async function renderList(kind = kinds[0], under = null) {
      const records = await allRecords();
      const { items, total, active, toolbar, more } = control.apply(records);
      const head = html`<header><h1>${under ? under.title : def.name}</h1><div class="actions">${overflowMenu([
        ...(records.length ? [{ label: "Export as CSV", icon: "download", export: collection, collapse: "always" }] : []),
        { label: `New ${one}`, go: at("new"), key: "n", primary: true }
      ])}</div></header>`;
      const switcher = records.length && def.switcher !== false ? kindToggle(kind) : "";
      const page = !records.length ? emptyState(def.empty || `No ${String(def.name).toLowerCase()} yet`)
        : !total ? html`${toolbar}${empty("", { action: control.clearAction })}`
        : html`${toolbar}${active ? html`<p class="muted">${total} of ${records.length}</p>` : ""}${body(kind, items)}${more}`;
      if (under) return html`${head}<div class="ext-tabs">${under.tabs}${switcher}</div><div id="${under.panel}">${page}</div>`;
      return html`${head}${switcher}${page}`;
    }

    function renderForm(path, values, heading, back) {
      const draft = drafts.get(path);
      return buildForm(schema, draft ? draft.values : values, { action: own("save"), title: heading, back, cancel: back.go, errors: draft && draft.errors, error: draft && draft.error, fields: formFields });
    }

    async function renderRecord(recordId, sub) {
      let record;
      try {
        record = await call("records.get", [collection, recordId]);
      } catch {
        return html`${backLink({ label: def.name, go: at("") })}${emptyState(`This ${one} was deleted`)}`;
      }
      if (sub === "edit") return renderForm(`${recordId}/edit`, valuesOf(record), `Edit ${title(record)}`, { label: title(record), go: at(recordId) });
      const body = typeof def.detail === "function" ? await def.detail(record) : facts(record);
      // `actions(record)` adds the extension's own buttons after Edit.
      const extra = typeof def.actions === "function" ? (await def.actions(record)) || [] : [];
      return html`${recordHeader({
        back: { label: def.name, go: at("") },
        title: title(record),
        record: `${collection}/${recordId}`,
        actions: [
          { label: "Edit", icon: "pencil", go: at(`${recordId}/edit`), key: "e", primary: true },
          ...extra,
          { label: `Delete ${one}`, action: own("delete"), value: recordId, danger: true }
        ]
      })}${body}`;
    }

    async function save(data, path) {
      const [recordId, sub] = path.split("/");
      const editing = sub === "edit";
      const { data: values, errors, ok } = readForm(schema, data, { fields: formFields });
      if (!ok) {
        // What was typed into a field with an error, so the form shows it again.
        const shown = { ...values };
        for (const key of Object.keys(errors)) shown[key] = data[FIELD + key];
        drafts.set(path, { values: shown, errors });
        return;
      }
      try {
        // A newly chosen image is stored first, and the record keeps its handle.
        for (const f of fields) {
          const chosen = values[f.id];
          if (f.type !== "image" || typeof chosen !== "string" || !chosen.startsWith("data:image/")) continue;
          const prop = schema.properties[f.id];
          const attach = prop["x-original"] === true;
          const type = /^data:image\/(\w+)/.exec(chosen)[1].replace("jpeg", "jpg");
          // A name of its own, so two records never share one workspace file
          // and a sealed record's title never names a file.
          const put = await call("files.put", [chosen, attach ? { attach: true, name: `${collection}-${crypto.randomUUID().slice(0, 8)}.${type}` } : undefined]);
          values[f.id] = attach ? put.handle : put;
          // `x-name` names the property that keeps the workspace file's name,
          // which a canvas card or a note's image link goes by.
          if (attach && typeof prop["x-name"] === "string") values[prop["x-name"]] = put.name;
        }
        const [payload, options] = split(typeof def.beforeSave === "function" ? (await def.beforeSave(values)) || values : values);
        const record = editing
          ? await call("records.update", [collection, recordId, payload, options])
          : await call("records.create", [collection, withoutNulls(payload), options]);
        drafts.delete(path);
        // `afterSave` may answer a toast of its own, such as one with Undo.
        const toast = typeof def.afterSave === "function" ? await def.afterSave(record, { created: !editing }) : null;
        return { go: at(record.id), toast: toast || "Saved" };
      } catch (e) {
        drafts.set(path, { values, error: String((e && e.message) || e) });
      }
    }

    cruds.set(id, async (what, data, ctx) => {
      const path = local(String(ctx.path || ""));
      if (what === "save") return save(data, path);
      if (what === "delete") {
        const recordId = String(data.value || "");
        const record = await call("records.get", [collection, recordId]);
        await call("records.delete", [collection, recordId]);
        // The same id, so links and mentions of the record work again.
        const restore = async () => {
          const back = await call("records.create", [collection, record.data, { id: record.id, ...(tagged && { tags: record.tags || [] }) }]);
          return { go: at(back.id) };
        };
        return { go: at(""), toast: { text: `Deleted ${one}`, undo: undo(restore) } };
      }
    });

    const view = {
      id,
      name: def.name,
      icon: def.icon,
      // `path` is the crud's own part of the route, after `base`. `under` puts
      // the list under the tabs of the view that holds the crud.
      render({ path, under }) {
        if (!path) return renderList(undefined, under);
        if (path.startsWith("as-") && kinds.includes(path.slice(3))) return renderList(path.slice(3), under);
        if (path === "new") return renderForm("new", def.defaults || {}, `New ${one}`, { label: def.name, go: at("") });
        const [recordId, sub] = path.split("/");
        return renderRecord(recordId, sub);
      },
      action(name, data, ctx) {
        if (typeof def.action === "function") return def.action(name, data, ctx);
      }
    };
    // `register: false` leaves the tab to the extension, which shows the
    // crud inside one of its own views through `render` and `action`.
    if (def.register !== false) registerView(view);
    // Extensions published before `under` pass `switcher: false` and draw the
    // "Show as" choice themselves with `showAs(path)`. An installed one stays
    // on that version until someone who manages the workspace updates it.
    const showAs = (path) => {
      const kind = String(path || "").replace(/^as-/, "");
      return kindToggle(kinds.includes(kind) ? kind : kinds[0]);
    };
    return { render: view.render, action: view.action, showAs };
  }

  const form = (ref, values, opts) => buildForm(schemaOf(ref), values, opts);
  const read = (ref, fields, opts) => readForm(schemaOf(ref), fields, opts);

  const api = Object.freeze({
    html, raw, escape: escapeHtml, list, table, crud, form, readForm: read, undo,
    back: backLink, empty,
    confirm: confirmButton, date: formatDate, stats, progress, checklist,
    note: noteLink, notePicker, tag, tagPicker, choicesPicker, recordPicker, recordLink, sortable, chart, overflowMenu, rowMenu, contextMenu, adaptiveButton, mentions, suggestions, part, history, marks, image, imageInput, tabs,
    recordHeader, formPage, field: labelledField, fieldRow, repeatRow, section, inlineForm, autosave, writingField, avatar,
    // The extension's own CSS for its own classes; the host checks it.
    style(css) {
      if (typeof css !== "string") throw new Error("ui.style takes CSS text");
      registerStyle(css);
    }
  });
  return { api, act };
}
