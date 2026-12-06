import type { Store } from "../../store";
import type { Passkey } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { fmtRelative } from "../../format";
import { inTauri, openExternal } from "../../platform";
import { removeItem, Row, SettingsList, useLoad } from "./row";

const fromB64 = (value: string) => {
  const s = value.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(s + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
};
const toB64 = (buffer: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// Passkeys of the signed-in identity. The server accepts a new passkey only
// from its own web origin, so the desktop app adds one in the web app.
export function Passkeys(props: { store: Store }) {
  const { value: loaded, setValue: setPasskeys, error, load } = useLoad(() => props.store.api.passkeys());
  const passkeys = (): Passkey[] => loaded() || [];
  const api = () => props.store.api;
  const here = () => !inTauri() && typeof window.PublicKeyCredential !== "undefined";

  async function add() {
    if (!here()) return openExternal(`${props.store.server}/${props.store.accountId}/app/settings/sign-in-and-devices`);
    await attempt(async () => {
      const { challenge_token, ...options } = await api().passkeyOptions();
      const user = options.user as { id: string; name: string; displayName: string };
      const exclude = (options.excludeCredentials as { type: "public-key"; id: string }[] | undefined) || [];
      let credential: PublicKeyCredential | null;
      try {
        credential = (await navigator.credentials.create({
          publicKey: {
            ...(options as unknown as PublicKeyCredentialCreationOptions),
            challenge: fromB64(options.challenge),
            user: { ...user, id: new TextEncoder().encode(user.id) },
            excludeCredentials: exclude.map((c) => ({ ...c, id: fromB64(c.id) }))
          }
        })) as PublicKeyCredential | null;
      } catch (e) {
        // The browser's dialog was cancelled or timed out.
        if ((e as Error).name === "NotAllowedError") return;
        throw e;
      }
      if (!credential) return;
      const r = credential.response as AuthenticatorAttestationResponse;
      const encoded = {
        id: credential.id, rawId: toB64(credential.rawId), type: credential.type,
        response: { clientDataJSON: toB64(r.clientDataJSON), attestationObject: toB64(r.attestationObject) }
      };
      const added = await api().registerPasskey(encoded, challenge_token, "");
      setPasskeys([...passkeys(), added]);
    });
  }

  const replace = (p: Passkey) => setPasskeys(passkeys().map((x) => (x.id === p.id ? p : x)));

  function rename(p: Passkey, name: string) {
    if (!name.trim() || name === p.name) return;
    attempt(async () => replace(await api().renamePasskey(p.id, name.trim())));
  }

  const remove = (p: Passkey) =>
    removeItem(p, setPasskeys, { title: `Remove ${p.name}?`, body: "You can still sign in with an email code.", action: "Remove" }, () => api().deletePasskey(p.id));

  return (
    <div class="group">
      <h2>Passkeys</h2>
      <SettingsList items={loaded()} error={error()} retry={load} empty="No passkeys">{(p) => (
        <div class="row">
          <div>
            <input type="text" value={p.name} maxLength={80} aria-label={`Rename passkey ${p.name}`} onChange={(e) => rename(p, e.currentTarget.value)} />
            <div class="hint">Added {fmtRelative(p.created_at)}</div>
          </div>
          <Button size="sm" variant="outline" onClick={() => remove(p)}>Remove</Button>
        </div>
      )}</SettingsList>
      <Row label="Add a passkey">
        <Button size="sm" variant="outline" onClick={() => void add()}>{here() ? "Add" : "Open in browser"}</Button>
      </Row>
    </div>
  );
}
