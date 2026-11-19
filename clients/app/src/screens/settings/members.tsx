import { createSignal, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { Member, Members as MemberList } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { confirm } from "../confirm";
import { LoadState, Row, useLoad } from "./row";

// Who is in the workspace and who is invited. Admins and the owner invite
// and remove.
export function Members(props: { store: Store }) {
  const { value: loaded, setValue: setList, error, load } = useLoad(() => props.store.api.members());
  const [email, setEmail] = createSignal("");
  const api = () => props.store.api;
  const list = (): MemberList => loaded() || { members: [], invitations: [] };

  const me = () => list().members.find((m) => m.you);
  const manager = () => ["admin", "owner"].includes(me()?.role || "");

  async function invite(e: SubmitEvent) {
    e.preventDefault();
    const ok = await attempt(async () => setList(await api().invite(email().trim())));
    if (ok) setEmail("");
  }

  async function remove(m: Member) {
    if (!(await confirm(`Remove ${m.name} from ${props.store.workspaceName}?`, { action: "Remove", danger: true }))) return;
    if (await attempt(() => api().removeMember(m.id))) setList({ ...list(), members: list().members.filter((x) => x.id !== m.id) });
  }

  async function withdraw(i: { id: string; email_address: string }) {
    if (!(await confirm(`Withdraw the invite to ${i.email_address}?`, { body: "The link in their email stops working.", action: "Withdraw", danger: true }))) return;
    if (await attempt(() => api().deleteInvitation(i.id))) setList({ ...list(), invitations: list().invitations.filter((x) => x.id !== i.id) });
  }

  return (
    <div class="group">
      <h2>Members</h2>
      <Show when={!loaded()}><LoadState error={error()} retry={load} /></Show>
      <For each={list().members}>{(m) => (
        <Row label={m.you ? `${m.name} (you)` : m.name} hint={m.email_address}>
          <div class="row">
            <span class="chip">{m.role}</span>
            <Show when={manager() && m.role !== "owner" && !m.you}>
              <Button size="sm" variant="destructive" onClick={() => remove(m)}>Remove</Button>
            </Show>
          </div>
        </Row>
      )}</For>
      <For each={list().invitations}>{(i) => (
        <Row label={i.email_address} hint="Invited">
          <div class="row">
            <span class="chip">pending</span>
            <Show when={manager()}><Button size="sm" variant="outline" onClick={() => withdraw(i)}>Withdraw</Button></Show>
          </div>
        </Row>
      )}</For>
      <Show when={manager()}>
        <Row label="Invite" hint="Someone with a profile joins at once; anyone else gets an email.">
          <form class="row" onSubmit={invite}>
            <input type="email" required value={email()} placeholder="sam@company.com" aria-label="Email address" spellcheck={false} onInput={(e) => setEmail(e.currentTarget.value)} />
            <Button size="sm" type="submit">Invite</Button>
          </form>
        </Row>
      </Show>
    </div>
  );
}
