import { For, Show, createResource } from "solid-js";
import type { Api } from "../api";
import type { PublicationKind, PublicationOptions, PublicationSettings } from "../types";

// Loaded with the publish panel's settings, outside the startup bundle.
const KINDS: [PublicationKind, string][] = [["page", "Note"], ["booking", "Booking page"], ["form", "Form"], ["gallery", "Gallery"]];
const LENGTHS = [15, 30, 45, 60, 90];
const REACHES = [7, 14, 30];

interface Install { extension_id: string; name: string; form_collections: string[] }
interface Target { extension_id: string; collection: string; label: string }

/** The collections a public form can add to. */
async function targets(api: Api): Promise<Target[]> {
  const installs = await api.get<Install[]>("/extensions");
  return installs.flatMap((i) => i.form_collections
    .map((c) => ({ extension_id: i.extension_id, collection: c, label: `${i.name}: ${c.replace(/_/g, " ")}` })));
}

const key = (t: { extension_id?: string; collection?: string }) => `${t.extension_id}/${t.collection}`;

export function PublishKind(props: {
  api: Api;
  kind: PublicationKind;
  options: PublicationOptions;
  replacements?: string[] | undefined;
  /** Another value reads the collections again. */
  registered: string;
  change: (settings: PublicationSettings) => Promise<boolean>;
}) {
  const [loaded] = createResource<Target[], string>(() => `registered ${props.registered}`, (_, { value }) => targets(props.api).catch(() => value ?? []));
  // The last list until the new one is here: reading the resource itself
  // would hide these settings meanwhile.
  const forms = () => loaded.latest;
  const booking = (patch: PublicationOptions) => props.change({ kind: "booking", options: { ...props.options, ...patch } });
  const form = (target: Target | undefined) =>
    target ? props.change({ kind: "form", options: { extension_id: target.extension_id, collection: target.collection } }) : Promise.resolve(false);
  const pick = (kind: PublicationKind) => (kind === "form" ? form(forms()?.[0]) : props.change({ kind, options: {} }));
  return (
    <fieldset class="publish-access publish-kind">
      <legend>Publish as</legend>
      <label for="publish-kind">Type</label>
      <select id="publish-kind" onChange={(e) => pick(e.currentTarget.value as PublicationKind)}>
        <For each={KINDS}>{([kind, label]) => (
          <option value={kind} selected={kind === props.kind} disabled={kind === "form" && !forms()?.length}>{label}</option>
        )}</For>
      </select>
      <Show when={props.kind === "booking"}>
        <label for="publish-length">Length</label>
        <select id="publish-length" onChange={(e) => booking({ minutes: Number(e.currentTarget.value) })}>
          <For each={LENGTHS}>{(n) => <option value={n} selected={n === (props.options.minutes ?? 30)}>{n} minutes</option>}</For>
        </select>
        <label for="publish-days">Ahead</label>
        <select id="publish-days" onChange={(e) => booking({ days: Number(e.currentTarget.value) })}>
          <For each={REACHES}>{(n) => <option value={n} selected={n === (props.options.days ?? 14)}>{n} days</option>}</For>
        </select>
      </Show>
      <Show when={props.kind === "form"}>
        <label for="publish-collection">Adds to</label>
        <select id="publish-collection" onChange={(e) => form(forms()?.find((t) => key(t) === e.currentTarget.value))}>
          <Show when={forms() && !forms()!.some((t) => key(t) === key(props.options))}>
            <option value="" selected disabled>Choose a collection</option>
          </Show>
          <For each={forms()}>{(t) => <option value={key(t)} selected={key(t) === key(props.options)}>{t.label}</option>}</For>
        </select>
        <Show when={props.replacements?.length}>
          <p class="publish-fields" role="status">None of the form's fields are left. If you publish it again, it asks for: {props.replacements!.join(", ")}</p>
        </Show>
      </Show>
    </fieldset>
  );
}
