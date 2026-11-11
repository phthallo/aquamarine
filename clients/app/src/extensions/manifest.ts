// An extension's manifest.json, checked before anything of it runs.
import spec from "./spec.json";
import { PREFIXES } from "../references";

declare const __APP_VERSION__: string;
export const APP_VERSION: string = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0";
export const API_VERSION: number = spec.apiVersion;
export const SCOPES: readonly string[] = spec.scopes;

export interface Manifest {
  id: string;
  name: string;
  version: string;
  minAppVersion: string;
  description: string;
  author: string;
  scopes: string[];
  main: string;
  // Declared data, registered with the server, which checks it in full.
  collections: Record<string, { description?: string; schema: Record<string, unknown> }>;
  tools: { name: string; collection: string; action: string; description: string }[];
  // Records notes can refer to: typing `prefix` in a note picks one by the
  // `title` field; opening it goes to `view` at the record's id.
  references: { prefix: string; collection: string; title: string; subtitle: string | null; view: string }[];
}

const NAME = /^[a-z][a-z0-9_]{0,30}$/;

const SEMVER = /^\d+\.\d+\.\d+$/;
const ID = /^[a-z0-9][a-z0-9-]{1,63}$/;

export function compareVersions(a: string, b: string) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  return 0;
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
  if (id === "aquamarine") throw new Error('manifest.json "id" cannot be "aquamarine", which the app keeps for itself');
  const name = text("name", 60);
  const version = text("version", 20);
  if (!SEMVER.test(version)) throw new Error('manifest.json "version" must be like 1.0.0');
  const minAppVersion = text("minAppVersion", 20);
  if (!SEMVER.test(minAppVersion)) throw new Error('manifest.json "minAppVersion" must be like 0.1.0');
  if (compareVersions(minAppVersion, appVersion) > 0) throw new Error(`${name} needs Aquamarine ${minAppVersion}; this is ${appVersion}`);
  if (m.scopes !== undefined && !Array.isArray(m.scopes)) throw new Error('manifest.json "scopes" must be a list');
  const scopes = [...new Set((m.scopes as unknown[] | undefined) || [])];
  for (const scope of scopes) {
    if (typeof scope !== "string" || !SCOPES.includes(scope)) throw new Error(`manifest.json asks for an unknown scope ${JSON.stringify(scope)}`);
  }
  const main = text("main", 100, false) || "main.js";
  if (!/^[\w.-]+\.js$/.test(main)) throw new Error('manifest.json "main" must be a .js file in the extension folder');
  const collections = (m.collections ?? {}) as Manifest["collections"];
  if (!collections || typeof collections !== "object" || Array.isArray(collections)) throw new Error('manifest.json "collections" must be an object');
  for (const [key, value] of Object.entries(collections)) {
    if (!NAME.test(key)) throw new Error(`manifest.json collection "${key}" must be lowercase letters, digits and underscores`);
    if (!value || typeof value.schema !== "object") throw new Error(`manifest.json collection "${key}" needs a schema`);
  }
  const tools = (m.tools ?? []) as Manifest["tools"];
  if (!Array.isArray(tools)) throw new Error('manifest.json "tools" must be a list');
  for (const tool of tools) {
    if (!tool || !NAME.test(String(tool.name)) || !Object.hasOwn(collections, String(tool.collection))) throw new Error(`manifest.json tool ${JSON.stringify(tool?.name)} must name a declared collection`);
  }
  const rawReferences = m.references ?? [];
  if (!Array.isArray(rawReferences)) throw new Error('manifest.json "references" must be a list');
  const references = rawReferences.map((r: Record<string, unknown> | null) => {
    const prefix = String(r?.prefix ?? "");
    if (prefix.length !== 1 || !PREFIXES.includes(prefix)) throw new Error(`manifest.json reference prefix must be one of ${PREFIXES.split("").join(" ")}`);
    if (!Object.hasOwn(collections, String(r!.collection))) throw new Error(`manifest.json reference ${prefix} must name a declared collection`);
    const field = (key: string, required: boolean) => {
      const value = r![key];
      if (value == null && !required) return null;
      if (typeof value !== "string" || !NAME.test(value)) throw new Error(`manifest.json reference ${prefix} needs "${key}" naming a field`);
      return value;
    };
    return { prefix, collection: String(r!.collection), title: field("title", true)!, subtitle: field("subtitle", false), view: field("view", true)! };
  });
  if (new Set(references.map((r) => r.prefix)).size < references.length) throw new Error("manifest.json claims one reference prefix twice");
  return { id, name, version, minAppVersion, description: text("description", 300, false), author: text("author", 100, false), scopes: scopes as string[], main, collections, tools, references };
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
}

// The community index: a JSON list of entries.
export function validateIndex(raw: unknown): IndexEntry[] {
  if (!Array.isArray(raw)) throw new Error("the extension index must be a list");
  return raw.map((entry, i) => {
    if (!entry || typeof entry !== "object") throw new Error(`index entry ${i} must be an object`);
    const e = entry as Record<string, unknown>;
    for (const key of ["id", "name", "url"]) if (typeof e[key] !== "string" || !e[key]) throw new Error(`index entry ${i} needs "${key}"`);
    if (!ID.test(e.id as string)) throw new Error(`index entry ${i} has a bad id`);
    if (e.version !== undefined && (typeof e.version !== "string" || !SEMVER.test(e.version))) throw new Error(`index entry ${i} has a bad version`);
    return { id: e.id as string, name: e.name as string, url: e.url as string, description: typeof e.description === "string" ? e.description : "", author: typeof e.author === "string" ? e.author : "", version: (e.version as string | undefined) ?? null };
  });
}
