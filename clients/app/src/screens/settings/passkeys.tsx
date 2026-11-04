import { createSignal, onMount, For } from "solid-js";
import type { Store } from "../../store";
import type { Passkey } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { fmtRelative } from "../../format";
import { openExternal } from "../../platform";
import { confirm } from "../confirm";
import { Row } from "./row";

// Passkeys of the signed-in identity: rename and remove here. Registering one
// is a WebAuthn ceremony the server only accepts from its own web origin, so
// adding happens in the browser.
export function Passkeys(props: { store: Store }) {
  const [passkeys, setPasskeys] = createSignal<Passkey[]>([]);
  const api = () => props.store.api;
  onMount(() => attempt(async () => setPasskeys(await api().passkeys())));

  const replace = (p: Passkey) => setPasskeys(passkeys().map((x) => (x.id === p.id ? p : x)));

  function rename(p: Passkey, name: string) {
    if (!name.trim() || name === p.name) return;
    attempt(async () => replace(await api().renamePasskey(p.id, name.trim())));
  }

  async function remove(p: Passkey) {
    if (!(await confirm(`Remove ${p.name}?`, { body: "You can still sign in with an email code.", action: "Remove", danger: true }))) return;
    if (await attempt(() => api().deletePasskey(p.id))) setPasskeys(passkeys().filter((x) => x.id !== p.id));
  }

  return (
    <div class="group">
      <h2>Passkeys</h2>
      <For each={passkeys()} fallback={<Row label="No passkeys" hint="Sign-in uses email codes until you add one."><span /></Row>}>{(p) => (
        <Row label={p.name} hint={`added ${fmtRelative(p.created_at)}`}>
          <div class="row">
            <input type="text" value={p.name} maxLength={60} aria-label="Passkey name" onChange={(e) => rename(p, e.currentTarget.value)} />
            <Button size="sm" variant="destructive" onClick={() => remove(p)}>Remove</Button>
          </div>
        </Row>
      )}</For>
      <Row label="Add a passkey" hint="Passkeys are registered in the browser, on the web settings page.">
        <Button size="sm" variant="outline" onClick={() => openExternal(`${props.store.server}/${props.store.accountId}/settings/passkeys`)}>Open in browser</Button>
      </Row>
    </div>
  );
}
