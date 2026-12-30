// An extension's manifest.json, checked before anything of it runs.
import spec from "./spec.json";
import { PREFIXES, RESERVED_KEYWORDS } from "../references";
import { EXTENSION_ICONS } from "./icons";
import { viewField } from "../views/generic/model.js";

declare const __APP_VERSION__: string;
export const APP_VERSION: string = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0";
export const API_VERSION: number = spec.apiVersion;
export const SCOPES: readonly string[] = spec.scopes;

// How a collection shows on the Collections screen. `view` is the view its
// tile and records open in, and `new` the path in that view of the form for
// a new record. `icon` is kept as written: one the app lacks is only known
// when it is drawn.
export interface Listing {
  name: string;
  singular: string;
  icon: string;
  view: string;
  title: string;
  subtitle: string | null;
  filters: string[];
  new: string | null;
}

export interface Manifest {
  id: string;
  name: string;
  version: string;
  minAppVersion: string;
  description: string;
  // Which captured entries belong in the extension and how it keeps them,
  // for the assistant on capture runs. Empty when it takes none.
  capture: string;
  author: string;
  scopes: string[];
  main: string;
  // Declared data, registered with the server, which checks it in full.
  // One without a `listing` does not show on the Collections screen.
  collections: Record<string, { description?: string; schema: Record<string, unknown>; listing?: Listing | null }>;
  tools: { name: string; collection: string; action: string; description: string }[];
  // Records notes can refer to: typing `prefix`, or `keyword` and a colon,
  // in a note picks one by the `title` field; opening it goes to `view` at
  // the record's id. A pill shows `icon` in place of the prefix. Without a
  // `keyword`, the collection name made singular is used when it can be.
  references: { prefix: string; keyword: string | null; icon: string | null; collection: string; title: string; subtitle: string | null; view: string }[];
  // Fields where a collection's records keep "<extension>/<record id>"
  // links, so the linked record can list them. `record` names the field
  // holding the id to open instead of the record's own, such as a person.
  links: { collection: string; fields: string[]; title: string; record: string | null }[];
  // Workflows the extension may set up for the member with
  // `aquamarine.workflows.ensure`. The server checks them in full.
  workflows: ManifestWorkflow[];
  // Words that, typed first in the composer, offer the extension's reading
  // as a chip named `name`; `readings.register` adds what it does.
  readings: { keyword: string; name: string }[];
  // One question the person answers when enabling it, each option adding
  // scopes to `scopes`.
  scopeChoices: ScopeChoices | null;
  // Sets of notes, projects, tasks, routines, workflows and saved views the member can
  // add in one go and undo as one (importers/blueprint.ts).
  blueprints: Blueprint[];
  // Extensions that are on and off with this one and show inside it, by id,
  // with the scopes each may ask for. A part keeps its own token, records
  // and tools; the two may read each other's records.
  parts: Record<string, string[]>;
  // The extension this one is a part of. It then has no place of its own in
  // the sidebar, Settings or the gallery.
  partOf: string | null;
}

// A note goes in `folder` ("Meetings/2026"), made when missing; `template`
// makes it a note template; `kind` "canvas" makes it a canvas, its body a
// JSON Canvas file.
export interface BlueprintNote { title: string; body: string; folder: string | null; template: boolean; icon: string | null; kind: "page" | "canvas" }
export interface BlueprintTask { title: string; notes: string | null; project: string | null; tags: string[]; checklist: string[] }
export interface BlueprintRoutine { name: string; days: string[]; steps: { name: string; minutes: number }[] }

export interface Blueprint {
  id: string;
  name: string;
  description: string;
  notes: BlueprintNote[];
  projects: string[];
  tasks: BlueprintTask[];
  routines: BlueprintRoutine[];
  // Ids from the manifest's `workflows`.
  workflows: string[];
  // Saved views as the author wrote them. Each is checked when the
  // blueprint is previewed (importers/blueprint_views.ts), so a bad one is
  // left out there and does not refuse the extension.
  views: unknown[];
}

const MAX_BLUEPRINTS = 10;
const MAX_BLUEPRINT_ITEMS = 50;
const MAX_TEMPLATE_BYTES = 64 * 1024;
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

function validateBlueprints(raw: unknown, workflows: ManifestWorkflow[]): Blueprint[] {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_BLUEPRINTS) throw new Error(`manifest.json "blueprints" must be a list of at most ${MAX_BLUEPRINTS}`);
  const blueprints = raw.map((b: Record<string, unknown> | null): Blueprint => {
    const id = String(b?.id ?? "");
    if (!NAME.test(id)) throw new Error(`manifest.json blueprint ${JSON.stringify(b?.id)} needs an "id" of lowercase letters, digits and underscores`);
    const where = `manifest.json blueprint ${id}`;
    const text = (value: unknown, what: string, max: number, required = true) => {
      if (value == null || value === "") {
        if (required) throw new Error(`${where} needs ${what}`);
        return "";
      }
      if (typeof value !== "string") throw new Error(`${where} ${what} must be a string`);
      if (new TextEncoder().encode(value).length > max) throw new Error(`${where} ${what} is longer than ${max} bytes`);
      return value;
    };
    const list = (key: string) => {
      const value = b![key] ?? [];
      if (!Array.isArray(value) || value.length > MAX_BLUEPRINT_ITEMS) throw new Error(`${where} "${key}" must be a list of at most ${MAX_BLUEPRINT_ITEMS}`);
      return value as Record<string, unknown>[];
    };
    const notes = list("notes").map((n) => {
      const folder = text(n?.folder, '"folder" of a note', 200, false);
      if (folder.split("/").some((s) => !s.trim()) && folder) throw new Error(`${where} note folder ${JSON.stringify(folder)} has an empty folder name`);
      const icon = text(n?.icon, '"icon" of a note', 16, false);
      if (n?.kind != null && n.kind !== "page" && n.kind !== "canvas") throw new Error(`${where} note "kind" must be "page" or "canvas"`);
      const kind: BlueprintNote["kind"] = n?.kind === "canvas" ? "canvas" : "page";
      return { title: text(n?.title, '"title" for each note', 200), body: text(n?.body, '"body" of a note', MAX_TEMPLATE_BYTES, false), folder: folder || null, template: n?.template === true, icon: icon || null, kind };
    });
    const projects = list("projects").map((p) => text(p as unknown, "a project name", 100));
    const tasks = list("tasks").map((t) => {
      const project = text(t?.project, '"project" of a task', 100, false);
      if (project && !projects.includes(project)) throw new Error(`${where} task "project" must name one of its "projects"`);
      const checklist = Array.isArray(t?.checklist) ? (t.checklist as unknown[]) : [];
      if (checklist.length > 20) throw new Error(`${where} task "checklist" holds at most 20 steps`);
      const tags = Array.isArray(t?.tags) ? (t.tags as unknown[]) : [];
      return {
        title: text(t?.title, '"title" for each task', 200),
        notes: text(t?.notes, '"notes" of a task', 4000, false) || null,
        project: project || null,
        tags: tags.map((tag) => text(tag, "a tag", 50)),
        checklist: checklist.map((s) => text(s, "a checklist step", 200))
      };
    });
    const routines = list("routines").map((r) => {
      const days = Array.isArray(r?.days) ? (r.days as unknown[]) : [];
      if (!days.every((d) => typeof d === "string" && DAYS.includes(d))) throw new Error(`${where} routine "days" must be weekday names such as "monday"`);
      const steps = Array.isArray(r?.steps) ? (r.steps as Record<string, unknown>[]) : [];
      if (!steps.length || steps.length > 20) throw new Error(`${where} routine needs "steps", 1 to 20`);
      return {
        name: text(r?.name, '"name" for each routine', 100),
        days: days as string[],
        steps: steps.map((s) => {
          const minutes = s?.minutes;
          if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < 1 || minutes > 600) throw new Error(`${where} routine step needs "minutes" from 1 to 600`);
          return { name: text(s?.name, '"name" for each routine step', 100), minutes };
        })
      };
    });
    const ids = list("workflows").map((w) => String(w));
    for (const w of ids) if (!workflows.some((d) => d.id === w)) throw new Error(`${where} names workflow ${JSON.stringify(w)}, which the manifest does not declare`);
    const views = list("views");
    if (!notes.length && !projects.length && !tasks.length && !routines.length && !ids.length && !views.length) throw new Error(`${where} adds nothing`);
    return { id, name: text(b!.name, '"name"', 60), description: text(b!.description, '"description"', 200, false), notes, projects, tasks, routines, workflows: ids, views };
  });
  if (new Set(blueprints.map((b) => b.id)).size < blueprints.length) throw new Error("manifest.json declares one blueprint id twice");
  return blueprints;
}

export interface ScopeChoices {
  question: string;
  default: string;
  options: ScopeOption[];
}

// `allows` and `limits` are one sentence each, shown under the option.
export interface ScopeOption { id: string; label: string; scopes: string[]; allows: string; limits: string }

// `purpose` finishes "<Extension> uses it to …" when the member pauses it.
export interface ManifestWorkflow {
  id: string;
  name: string;
  purpose: string;
  instructions: string;
  trigger: "manual" | "schedule" | "interval" | "change" | "relative";
  days?: string;
  run_at?: string;
  every_hours?: number;
  on_record?: string;
  on_action?: string;
  // relative: the record time it counts from, and minutes after it
  // (negative: before), at most a week either way.
  anchor?: "event_start" | "event_end" | "task_due" | "task_overdue";
  offset_minutes?: number;
  saves?: boolean;
  // auto: on a device while a collection it reaches is end-to-end
  // encrypted, else on the server.
  runs_on?: "server" | "device" | "auto";
}

const WORKFLOW_TRIGGERS = ["manual", "schedule", "interval", "change", "relative"];
const WORKFLOW_ANCHORS = ["event_start", "event_end", "task_due", "task_overdue"];
const MAX_OFFSET_MINUTES = 7 * 24 * 60;
const MAX_WORKFLOWS = 5;
const MAX_READINGS = 5;
const READING_KEYWORD = /^[a-z][a-z0-9-]{1,19}$/;

const NAME = /^[a-z][a-z0-9_]{0,30}$/;
const KEYWORD = /^[a-z]{2,20}$/;
// The id of a view, widget or command.
export const KIND = /^[a-z0-9][a-z0-9-]{0,39}$/;
// A path inside a view: empty, or segments of letters, digits, dashes and underscores.
export const VIEW_PATH = /^([\w-]+(\/[\w-]+)*)?$/;
const MAX_LISTING_FILTERS = 3;

// "recipes" to "recipe", "stories" to "story"; a manifest names irregular
// words itself.
function singular(name: string) {
  const word = name.replace(/[^a-z]/g, "");
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  return word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

const SEMVER = /^\d+\.\d+\.\d+$/;
const ID = /^[a-z0-9][a-z0-9-]{1,63}$/;
const NARROW_SCOPE = /^(read|write):extensions:([a-z0-9][a-z0-9-]{1,63})$/;
const OPTION_ID = /^[a-z][a-z0-9_-]{0,30}$/;
const MAX_OPTIONS = 5;

// A scope in spec.json, or `read:extensions:<id>` or `write:extensions:<id>`
// for one extension's records.
export function knownScope(scope: string) {
  return SCOPES.includes(scope) || NARROW_SCOPE.test(scope);
}

// The extension one of those narrow scopes is limited to.
export function narrowScope(scope: string) {
  const match = NARROW_SCOPE.exec(scope);
  return match ? { verb: match[1], extension: match[2] } : null;
}

// The option `choice` names, or the default when it names none.
export function chosenOption(manifest: Manifest, choice: string | null | undefined) {
  const choices = manifest.scopeChoices;
  if (!choices) return null;
  return choices.options.find((o) => o.id === choice) ?? choices.options.find((o) => o.id === choices.default)!;
}

// The scopes an extension's token gets: its manifest's, with the chosen option's.
export function tokenScopes(manifest: Manifest, choice: string | null | undefined) {
  return [...new Set([...manifest.scopes, ...(chosenOption(manifest, choice)?.scopes ?? [])])];
}

// What the person is asked to allow: those, and what its parts' tokens get.
export function effectiveScopes(manifest: Manifest, choice: string | null | undefined) {
  return [...new Set([...tokenScopes(manifest, choice), ...Object.values(manifest.parts).flat()])];
}

function validateScopeChoices(raw: unknown): ScopeChoices | null {
  if (raw == null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error('manifest.json "scopeChoices" must be an object with "question", "default" and "options"');
  const c = raw as Record<string, unknown>;
  const sentence = (value: unknown, what: string, max: number) => {
    if (typeof value !== "string" || !value.trim()) throw new Error(`manifest.json "scopeChoices" needs ${what}`);
    if (value.length > max) throw new Error(`manifest.json "scopeChoices" ${what} is longer than ${max} characters`);
    return value;
  };
  const question = sentence(c.question, '"question"', 200);
  if (!Array.isArray(c.options) || c.options.length < 2 || c.options.length > MAX_OPTIONS) throw new Error(`manifest.json "scopeChoices" needs "options", a list of 2 to ${MAX_OPTIONS}`);
  const options = c.options.map((o: Record<string, unknown> | null): ScopeOption => {
    const id = String(o?.id ?? "");
    if (!OPTION_ID.test(id)) throw new Error(`manifest.json scope option ${JSON.stringify(o?.id)} needs an "id" of lowercase letters, digits, dashes and underscores`);
    const scopes = o!.scopes;
    if (!Array.isArray(scopes)) throw new Error(`manifest.json scope option ${id} needs "scopes", a list`);
    for (const scope of scopes) {
      if (typeof scope !== "string" || !knownScope(scope)) throw new Error(`manifest.json scope option ${id} asks for an unknown scope ${JSON.stringify(scope)}`);
    }
    return {
      id,
      label: sentence(o!.label, `"label" for ${id}`, 60),
      scopes: [...new Set(scopes as string[])],
      allows: sentence(o!.allows, `"allows" for ${id}`, 200),
      limits: sentence(o!.limits, `"limits" for ${id}`, 200)
    };
  });
  if (new Set(options.map((o) => o.id)).size < options.length) throw new Error('manifest.json "scopeChoices" names one option id twice');
  const fallback = String(c.default ?? "");
  if (!options.some((o) => o.id === fallback)) throw new Error('manifest.json "scopeChoices" "default" must name one of its options');
  return { question, default: fallback, options };
}

export function compareVersions(a: string, b: string) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  return 0;
}

function validateListing(collection: string, raw: unknown, schema: unknown): Listing {
  const where = `manifest.json listing for ${collection}`;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${where} must be an object`);
  const l = raw as Record<string, unknown>;
  const label = (key: string) => {
    const sent = l[key];
    const value = typeof sent === "string" ? sent.trim() : "";
    if (!value || value.length > 40) throw new Error(`${where} needs "${key}", at most 40 characters`);
    return value;
  };
  const properties = ((schema as { properties?: unknown } | null)?.properties ?? {}) as Record<string, unknown>;
  const field = (key: string, value: unknown) => {
    if (typeof value !== "string" || !value) throw new Error(`${where} needs "${key}" naming a field`);
    if (!Object.hasOwn(properties, value)) throw new Error(`${where} "${key}" names ${JSON.stringify(value)}, a field its schema does not have`);
    return { id: value, type: viewField(value, properties[value])?.type };
  };
  const name = label("name");
  const singular = label("singular");
  const icon = label("icon");
  if (typeof l.view !== "string" || !KIND.test(l.view)) throw new Error(`${where} needs "view", the id of a view the extension registers`);
  const title = field("title", l.title);
  if (title.type !== "text") throw new Error(`${where} "title" names "${title.id}", which is not a text field`);
  const subtitle = l.subtitle == null ? null : field("subtitle", l.subtitle);
  if (subtitle && !subtitle.type) throw new Error(`${where} "subtitle" names "${subtitle.id}", a field the app cannot show`);
  const filters = l.filters ?? [];
  if (!Array.isArray(filters) || filters.length > MAX_LISTING_FILTERS) throw new Error(`${where} "filters" must be a list of at most ${MAX_LISTING_FILTERS} fields`);
  for (const f of filters.map((value) => field("filters", value))) {
    if (f.type !== "choice" && f.type !== "boolean") throw new Error(`${where} "filters" names "${f.id}", which is not a boolean and has no "enum"`);
  }
  if (new Set(filters).size < filters.length) throw new Error(`${where} "filters" names one field twice`);
  if (l.new != null && (typeof l.new !== "string" || !l.new || !VIEW_PATH.test(l.new))) throw new Error(`${where} "new" must be a path in its view, such as "new"`);
  return { name, singular, icon, view: l.view, title: title.id, subtitle: subtitle?.id ?? null, filters, new: (l.new as string | undefined) ?? null };
}

// Throws an Error naming the first problem; returns the manifest filled in.
export function validateManifest(raw: unknown, appVersion = APP_VERSION): Manifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("manifest.json must be an object");
  const m = raw as Record<string, unknown>;
  const text = (key: string, max: number, required = true) => {
    const value = m[key];
    if (value == null || value === "") {
      if (required) throw new Error(`manifest.json needs "${key}"`);
      return "";
    }
    if (typeof value !== "string") throw new Error(`manifest.json "${key}" must be a string`);
    if (value.length > max) throw new Error(`manifest.json "${key}" is longer than ${max} characters`);
    return value;
  };
  const id = text("id", 64);
  if (!ID.test(id)) throw new Error('manifest.json "id" must be lowercase letters, digits and dashes');
  // own-…: collections made without an extension's code.
  if (id === "aquamarine" || id.startsWith("own-")) throw new Error(`manifest.json "id" cannot be "${id}", which the app keeps for itself`);
  const name = text("name", 60);
  const version = text("version", 20);
  if (!SEMVER.test(version)) throw new Error('manifest.json "version" must be like 1.0.0');
  const minAppVersion = text("minAppVersion", 20);
  if (!SEMVER.test(minAppVersion)) throw new Error('manifest.json "minAppVersion" must be like 0.1.0');
  if (compareVersions(minAppVersion, appVersion) > 0) throw new Error(`${name} needs Aquamarine ${minAppVersion}; this is ${appVersion}`);
  if (m.scopes !== undefined && !Array.isArray(m.scopes)) throw new Error('manifest.json "scopes" must be a list');
  const scopes = [...new Set((m.scopes as unknown[] | undefined) || [])];
  for (const scope of scopes) {
    if (typeof scope !== "string" || !knownScope(scope)) throw new Error(`manifest.json asks for an unknown scope ${JSON.stringify(scope)}`);
  }
  const main = text("main", 100, false) || "main.js";
  if (!/^[\w.-]+\.js$/.test(main)) throw new Error('manifest.json "main" must be a .js file in the extension folder');
  const rawCollections = (m.collections ?? {}) as Manifest["collections"];
  if (!rawCollections || typeof rawCollections !== "object" || Array.isArray(rawCollections)) throw new Error('manifest.json "collections" must be an object');
  const collections: Manifest["collections"] = {};
  const listed = new Set<string>();
  for (const [key, value] of Object.entries(rawCollections)) {
    if (!NAME.test(key)) throw new Error(`manifest.json collection "${key}" must be lowercase letters, digits and underscores`);
    if (!value || typeof value.schema !== "object") throw new Error(`manifest.json collection "${key}" needs a schema`);
    const properties = (value.schema as { properties?: unknown } | null)?.properties;
    if (properties && typeof properties === "object" && Object.hasOwn(properties, "tags")) throw new Error(`manifest.json collection "${key}" must not declare tags, which every record has`);
    collections[key] = value;
    if (value.listing == null) continue;
    const listing = validateListing(key, value.listing, value.schema);
    // A record opens at its id in the view, which could not tell two collections apart.
    if (listed.has(listing.view)) throw new Error(`manifest.json listing for ${key} names view "${listing.view}", which another listing already has`);
    listed.add(listing.view);
    collections[key] = { ...value, listing };
  }
  const tools = (m.tools ?? []) as Manifest["tools"];
  if (!Array.isArray(tools)) throw new Error('manifest.json "tools" must be a list');
  for (const tool of tools) {
    if (!tool || !NAME.test(String(tool.name)) || !Object.hasOwn(collections, String(tool.collection))) throw new Error(`manifest.json tool ${JSON.stringify(tool?.name)} must name a declared collection`);
  }
  const rawReferences = m.references ?? [];
  if (!Array.isArray(rawReferences)) throw new Error('manifest.json "references" must be a list');
  const references = rawReferences.map((r: Record<string, unknown> | null) => {
    // Without a prefix the reference names its records' links but nothing
    // typed in a note opens its picker.
    // A saved manifest holds "" for no prefix.
    const typed = r?.prefix != null && r.prefix !== "";
    const prefix = typed ? String(r!.prefix) : "";
    if (typed && (prefix.length !== 1 || !PREFIXES.includes(prefix))) throw new Error(`manifest.json reference prefix must be one of ${PREFIXES.split("").join(" ")}`);
    if (!Object.hasOwn(collections, String(r?.collection))) throw new Error(`manifest.json reference ${prefix} must name a declared collection`);
    const field = (key: string, required: boolean) => {
      const value = r![key];
      if (value == null && !required) return null;
      if (typeof value !== "string" || !NAME.test(value)) throw new Error(`manifest.json reference ${prefix} needs "${key}" naming a field`);
      return value;
    };
    const usable = (word: string) => KEYWORD.test(word) && !RESERVED_KEYWORDS.includes(word);
    let keyword: string | null = null;
    if (!typed) {
      if (r!.keyword != null) throw new Error(`manifest.json reference for ${String(r!.collection)} needs a prefix to have a keyword`);
    } else if (r!.keyword != null) {
      keyword = String(r!.keyword);
      if (!usable(keyword)) throw new Error(`manifest.json reference ${prefix} needs "keyword", 2 to 20 lowercase letters that do not start a link such as "https"`);
    } else if (usable(singular(String(r!.collection)))) {
      keyword = singular(String(r!.collection));
    }
    const icon = r!.icon == null ? null : String(r!.icon);
    if (icon != null && !Object.hasOwn(EXTENSION_ICONS, icon)) throw new Error(`manifest.json reference ${prefix} names an unknown icon ${JSON.stringify(icon)}`);
    return { prefix, keyword, icon, collection: String(r!.collection), title: field("title", true)!, subtitle: field("subtitle", false), view: field("view", true)! };
  });
  const prefixes = references.map((r) => r.prefix).filter(Boolean);
  if (new Set(prefixes).size < prefixes.length) throw new Error("manifest.json claims one reference prefix twice");
  const rawLinks = m.links ?? [];
  if (!Array.isArray(rawLinks) || rawLinks.length > 10) throw new Error('manifest.json "links" must be a list of at most 10');
  const links = rawLinks.map((l: Record<string, unknown> | null) => {
    const collection = String(l?.collection ?? "");
    if (!Object.hasOwn(collections, collection)) throw new Error(`manifest.json links must each name a declared collection`);
    const fields = l!.fields;
    if (!Array.isArray(fields) || !fields.length || fields.length > 10 || !fields.every((f) => typeof f === "string" && NAME.test(f))) {
      throw new Error(`manifest.json links for ${collection} need "fields", a list of field names`);
    }
    const field = (key: string, required: boolean) => {
      const value = l![key];
      if (value == null && !required) return null;
      if (typeof value !== "string" || !NAME.test(value)) throw new Error(`manifest.json links for ${collection} need "${key}" naming a field`);
      return value;
    };
    return { collection, fields: fields as string[], title: field("title", true)!, record: field("record", false) };
  });
  const rawWorkflows = m.workflows ?? [];
  if (!Array.isArray(rawWorkflows) || rawWorkflows.length > MAX_WORKFLOWS) throw new Error(`manifest.json "workflows" must be a list of at most ${MAX_WORKFLOWS}`);
  const workflows = rawWorkflows.map((w: Record<string, unknown> | null) => {
    const wid = String(w?.id ?? "");
    if (!NAME.test(wid)) throw new Error(`manifest.json workflow ${JSON.stringify(w?.id)} needs an "id" of lowercase letters, digits and underscores`);
    for (const key of ["name", "purpose", "instructions"]) {
      if (typeof w![key] !== "string" || !(w![key] as string).trim()) throw new Error(`manifest.json workflow ${wid} needs "${key}"`);
    }
    if (!WORKFLOW_TRIGGERS.includes(String(w!.trigger))) throw new Error(`manifest.json workflow ${wid} "trigger" must be one of ${WORKFLOW_TRIGGERS.join(", ")}`);
    if (w!.trigger === "relative") {
      if (!WORKFLOW_ANCHORS.includes(String(w!.anchor))) throw new Error(`manifest.json workflow ${wid} "anchor" must be one of ${WORKFLOW_ANCHORS.join(", ")}`);
      const offset = w!.offset_minutes;
      if (!Number.isInteger(offset) || Math.abs(offset as number) > MAX_OFFSET_MINUTES) throw new Error(`manifest.json workflow ${wid} "offset_minutes" must be a whole number from -${MAX_OFFSET_MINUTES} to ${MAX_OFFSET_MINUTES}`);
      if (w!.runs_on === "device" || w!.runs_on === "auto") throw new Error(`manifest.json workflow ${wid} with a "relative" trigger runs on the server`);
    }
    return w as unknown as ManifestWorkflow;
  });
  if (new Set(workflows.map((w) => w.id)).size < workflows.length) throw new Error("manifest.json declares one workflow id twice");
  const rawReadings = m.readings ?? [];
  if (!Array.isArray(rawReadings) || rawReadings.length > MAX_READINGS) throw new Error(`manifest.json "readings" must be a list of at most ${MAX_READINGS}`);
  const readings = rawReadings.map((r: Record<string, unknown> | null) => {
    const keyword = String(r?.keyword ?? "");
    if (!READING_KEYWORD.test(keyword) || RESERVED_KEYWORDS.includes(keyword)) {
      throw new Error(`manifest.json reading ${JSON.stringify(r?.keyword)} needs "keyword", 2 to 20 lowercase letters, digits and dashes that do not start a link such as "https"`);
    }
    const name = typeof r!.name === "string" ? r!.name.trim() : "";
    if (!name || name.length > 40) throw new Error(`manifest.json reading ${keyword} needs "name", at most 40 characters`);
    return { keyword, name };
  });
  if (new Set(readings.map((r) => r.keyword)).size < readings.length) throw new Error("manifest.json declares one reading keyword twice");
  const scopeChoices = validateScopeChoices(m.scopeChoices);
  // The server refuses line breaks in these, because they go into the assistant's prompt.
  const oneLine = (key: string) => {
    const value = text(key, 300, false);
    if ([...value].some((c) => { const n = c.codePointAt(0)!; return n < 0x20 || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029; })) {
      throw new Error(`manifest.json "${key}" must be one line of plain text`);
    }
    return value;
  };
  const description = oneLine("description");
  const capture = oneLine("capture");
  const blueprints = validateBlueprints(m.blueprints, workflows);
  const parts = (m.parts ?? {}) as Manifest["parts"];
  for (const [part, asked] of Object.entries(parts)) {
    if (!ID.test(part) || !Array.isArray(asked) || !asked.every((s) => typeof s === "string" && knownScope(s))) throw new Error(`manifest.json part ${JSON.stringify(part)} needs a list of known scopes`);
  }
  return { id, name, version, minAppVersion, description, capture, author: text("author", 100, false), scopes: scopes as string[], main, collections, tools, references, links, workflows, readings, scopeChoices, blueprints, parts, partOf: text("partOf", 64, false) || null };
}

export interface IndexEntry {
  id: string;
  name: string;
  description: string;
  author: string;
  // The folder holding manifest.json and the entry file, relative to the index.
  url: string;
  // The manifest's version, so installed copies can be checked without fetching each manifest.
  version: string | null;
  // The SHA-256 of the entry file, in lowercase hex. Install refuses other
  // code, and only an entry with one is installed on a device by itself.
  sha256: string | null;
  // As in the manifest: the gallery lists no part.
  partOf?: string | null;
}

const SHA256 = /^[0-9a-f]{64}$/;

// The community index: a JSON list of entries.
export function validateIndex(raw: unknown): IndexEntry[] {
  if (!Array.isArray(raw)) throw new Error("the extension index must be a list");
  return raw.map((entry, i) => {
    if (!entry || typeof entry !== "object") throw new Error(`index entry ${i} must be an object`);
    const e = entry as Record<string, unknown>;
    for (const key of ["id", "name", "url"]) if (typeof e[key] !== "string" || !e[key]) throw new Error(`index entry ${i} needs "${key}"`);
    if (!ID.test(e.id as string)) throw new Error(`index entry ${i} has a bad id`);
    if (e.version !== undefined && (typeof e.version !== "string" || !SEMVER.test(e.version))) throw new Error(`index entry ${i} has a bad version`);
    if (e.sha256 !== undefined && (typeof e.sha256 !== "string" || !SHA256.test(e.sha256))) throw new Error(`index entry ${i} has a bad sha256`);
    return { id: e.id as string, name: e.name as string, url: e.url as string, description: typeof e.description === "string" ? e.description : "", author: typeof e.author === "string" ? e.author : "", version: (e.version as string | undefined) ?? null, sha256: (e.sha256 as string | undefined) ?? null, partOf: typeof e.partOf === "string" ? e.partOf : null };
  });
}
