// A change made offline to a record that was merged into another one before the
// change was sent. The kept record gets what it lacks of it, and the person is
// told of the fields that it already has another value in.
import { ApiError } from "./api";
import { hostFor } from "./extensions/hosts";
import type { ExtensionHost } from "./extensions/host";
import { keysFor, type StoredRecord } from "./collection_keys";
import { fieldWord } from "./field_labels";
import { notice } from "./notify";
import { openRecord } from "./screens/open_reference";
import type { Store } from "./store";
import type { Entry, ExtensionRecordWrite } from "./store/shared";
import { runsJson, wasmRuns } from "./wasm_runs";

type Data = Record<string, unknown>;

const DONE: Record<string, string> = { "project.archive": "archived", "project.restore": "restored", "project.delete": "deleted", delete: "deleted" };
// What was left alone, by the kept record, as the changes of one flush come
// one by one and a notice replaces the one before.
const told = new Map<string, Set<string>>();

// Throws when the kept record can't be read or changed yet.
export async function passOn(store: Store, entry: Entry, into: string) {
  try {
    if (entry.kind === "ext_record" && entry.op === "update") return await toRecord(store, entry, into);
    // The feed left it as this change made it.
    if ("id" in entry) store.projects.delete(entry.id);
    if (entry.kind === "project.update") {
      const [now, was] = await Promise.all([store.api.project(into), store.api.project(entry.id)]);
      const { changed, left } = await folded(edited(entry.attrs as Data, was as unknown as Data), now as unknown as Data, into, { other_names: 20 });
      // Its place in the list is no detail of it.
      if (Object.keys(changed).length) await store.updateProject(into, changed);
      return tell(store, `aquamarine/project-${into}`, now.name, left.filter((f) => f !== "position"));
    }
    const done = DONE[entry.kind === "ext_record" ? entry.op : entry.kind];
    notice({ kind: "warning", text: `Not ${done ?? "saved"}: it was merged into another ${entry.kind === "ext_record" ? "record" : "project"}.` });
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
    notice({ kind: "failed", text: "Not saved: the record was deleted." });
  }
}

async function toRecord(store: Store, write: ExtensionRecordWrite, into: string) {
  const { ext, collection } = write;
  const host = hostFor(store) as ExtensionHost;
  const keys = keysFor(store);
  const row = { ...await store.api.get<StoredRecord>(`/extensions/${ext}/records/${collection}/${write.record}`), extension_id: ext, collection };
  const was = (await keys.open(row)).data ?? {};
  const sent = (write.changes ? (await keys.open({ ...row, ...write.changes })).data : write.body?.data as Data | undefined) ?? {};
  const now = await host.record(ext, collection, into);
  if (!now) throw new ApiError(404, "not found");
  const { changed, left } = await folded(edited(sent, was), now.data ?? {}, now.id, host.limits(ext, collection));
  const tags = [...new Set([...now.tags ?? [], ...(write.body?.tags as string[] | undefined) ?? []])];
  const tagged = tags.length > (now.tags ?? []).length;
  // This change is still queued, so that one waits behind it and isn't lost.
  if (tagged || Object.keys(changed).length) await host.updateRecord(ext, collection, now.id, changed, tagged ? tags : undefined);
  const name = now.data?.name;
  tell(store, `${ext}/${now.id}`, typeof name === "string" ? name : "another record", left);
}

// The fields that the change gives another value than the record had: a form
// sends those that were left alone too.
const edited = (sent: Data, was: Data) => Object.fromEntries(Object.entries(sent).filter(([field, value]) => JSON.stringify(value ?? null) !== JSON.stringify(was[field] ?? null)));

async function folded(sent: Data, now: Data, id: string, most: Record<string, number>): Promise<{ changed: Data; left: string[] }> {
  return JSON.parse((await wasmRuns()).fold_change(runsJson(sent), runsJson(now), id, JSON.stringify(most)));
}

function tell(store: Store, ref: string, name: string, left: string[]) {
  if (!left.length) return;
  const all = told.get(ref) ?? new Set<string>();
  for (const field of left) all.add(fieldWord(field));
  told.set(ref, all);
  const [extension, id] = ref.split("/") as [string, string];
  notice({
    kind: "warning", stay: true, onDone: () => told.delete(ref),
    text: `The record you changed was merged into “${name}”. Not changed there: ${[...all].join(", ")}.`,
    action: { label: "Open", run: () => void openRecord(store, { go: (route) => { location.hash = `#/${route}`; } }, extension, id) }
  });
}
