import { createMemo, For, Show } from "solid-js";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import type { AiSettings } from "../../types";
import { agreedHosts, entriesSent, personKey, providerEndpoint, saveAgreedHost, type AgreedUse } from "../../suggest_setting";
import { confirm } from "../confirm";
import { SwitchRow } from "./row";

interface Use { use: AgreedUse; label: (name: string) => string; title: (name: string) => string; body: (name: string, host: string) => string }

const USES: Use[] = [
  {
    use: "entries",
    label: (name) => `Send what I write to ${name}`,
    title: (name) => `Send what you write to ${name}?`,
    body: (name, host) => entriesSent(name, host).replace(/^w/, "W")
  },
  {
    use: "people",
    label: (name) => `Send my answers to ${name} to find people`,
    title: (name) => `Send your answers to ${name}?`,
    body: (name, host) => `To find the people in an answer in Today, it is sent without encryption to the server and to ${name === host ? host : `${name} (${host})`}.`
  }
];

// Take back what a person allowed to be sent in an encrypted workspace: one
// row for each use and host. Once shown, a row stays while the page is open,
// so that it doesn't disappear under the pointer.
export function ConsentRows(props: { store: Store; settings: AiSettings }) {
  const store = useStore(props.store);
  const person = createMemo(() => personKey(store()));
  // By host. A host that no provider has any more goes by its address.
  const names = createMemo(() => {
    const found = new Map<string, string>();
    for (const provider of props.settings.providers) {
      const endpoint = providerEndpoint({ ...props.settings, providers: [provider] });
      if (endpoint && (provider.selected || !found.has(endpoint.host))) found.set(endpoint.host, endpoint.name);
    }
    return found;
  });
  const name = (host: string) => names().get(host) ?? host;
  async function toggle({ use, title, body }: Use, host: string, allow: boolean) {
    if (allow && !(await confirm(title(name(host)), { body: body(name(host), host), action: "Turn on" }))) return;
    saveAgreedHost(props.store, use, host, allow);
    props.store.changed();
  }
  return (
    <Show when={person()} keyed>{(_) => (
      <For each={USES}>{(row) => {
        const hosts = createMemo<string[]>((was) => [...new Set([...was, ...agreedHosts(store(), row.use)])], []);
        const shared = (host: string) => hosts().some((other) => other !== host && name(other) === name(host));
        return (
          <For each={hosts()}>{(host) => (
            <SwitchRow label={row.label(name(host))} hint={shared(host) ? host : null} checked={agreedHosts(store(), row.use).includes(host)}
              onChange={(allow) => toggle(row, host, allow)} />
          )}</For>
        );
      }}</For>
    )}</Show>
  );
}
