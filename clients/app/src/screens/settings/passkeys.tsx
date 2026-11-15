import { For, Show } from "solid-js";
import type { Store } from "../../store";
import type { Passkey } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { fmtRelative } from "../../format";
import { openExternal } from "../../platform";
import { confirm } from "../confirm";
import { LoadState, Row, useLoad } from "./row";

// Passkeys of the signed-in identity: rename and remove here. Registering one
// is a WebAuthn ceremony the server only accepts from its own web origin, so
// adding happens in the browser.
export function Passkeys(props: { store: Store }) {
  const { value: loaded, setValue: setPasskeys, error, load } = useLoad(() => props.store.api.passkeys());
  const passkeys = (): Passkey[] => loaded() || [];
  const api = () => props.store.api;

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
      <Show when={loaded()} fallback={<LoadState error={error()} retry={load} />}>
        <For each={passkeys()} fallback={<Row label="No passkeys" hint="Sign-in uses email codes until you add one." />}>{(p) => (
          <div class="row">
            <div>
              <input type="text" value={p.name} maxLength={60} aria-label={`Rename passkey ${p.name}`} onChange={(e) => rename(p, e.currentTarget.value)} />
              <div class="hint">Added {fmtRelative(p.created_at)}</div>
            </div>
            <Button size="sm" variant="destructive" onClick={() => remove(p)}>Remove</Button>
          </div>
        )}</For>
      </Show>
      <Row label="Add a passkey" hint="Registered on the web settings page.">
        <Button size="sm" variant="outline" onClick={() => openExternal(`${props.store.server}/${props.store.accountId}/settings/passkeys`)}>Open in browser</Button>
      </Row>
    </div>
  );
}
