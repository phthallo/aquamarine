import { createSignal, onMount, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { Member, Members as MemberList } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { confirm } from "../confirm";
import { Row } from "./row";

// Who is in the workspace and who is invited. Admins and the owner invite
// and remove.
export function Members(props: { store: Store }) {
  const [list, setList] = createSignal<MemberList>({ members: [], invitations: [] });
  const [email, setEmail] = createSignal("");
  const api = () => props.store.api;
  onMount(() => attempt(async () => setList(await api().members())));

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

  async function withdraw(id: string) {
    if (await attempt(() => api().deleteInvitation(id))) setList({ ...list(), invitations: list().invitations.filter((x) => x.id !== id) });
  }

  return (
    <div class="group">
      <h2>Members</h2>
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
            <Show when={manager()}><Button size="sm" variant="outline" onClick={() => withdraw(i.id)}>Withdraw</Button></Show>
          </div>
        </Row>
      )}</For>
      <Show when={manager()}>
        <Row label="Invite" hint="Someone with a profile joins at once; anyone else gets an email.">
          <form class="row" onSubmit={invite}>
            <input type="email" required value={email()} placeholder="teammate@yourdomain.com" onInput={(e) => setEmail(e.currentTarget.value)} />
            <Button size="sm" type="submit">Invite</Button>
          </form>
        </Row>
      </Show>
    </div>
  );
}
