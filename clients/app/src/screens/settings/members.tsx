import { For, Show } from "solid-js";
import { lazy } from "../../lazy";
import type { Store } from "../../store";
import type { Invitation, Member, Members as MemberList } from "../../types";
import { AddRow } from "~/ui/add-row";
import { Button } from "~/ui/button";
import { Chip } from "~/ui/chip";
import { attempt, errorText } from "../../notify";
import { removeItem, Row, SettingsList, undoAdd, useLoad } from "./row";
import { withUnopenedKeys } from "../confirm";
import { Superseded } from "../../api";

const ROLES = { owner: "Owner", admin: "Admin", member: "Member" } as const;
const Agents = lazy(() => import("./agents"));

// Who is in the workspace and who is invited. Admins and the owner invite
// and remove; only the owner sets roles.
export function Members(props: { store: Store }) {
  const { value: loaded, setValue: setList, error, load } = useLoad(() => props.store.api.members());
  const api = () => props.store.api;
  const list = (): MemberList => loaded() || { members: [], invitations: [] };

  const me = () => list().members.find((m) => m.you);
  const manager = () => ["admin", "owner"].includes(me()?.role || "");
  const owner = () => me()?.role === "owner";

  async function setRole(m: Member, select: HTMLSelectElement) {
    const role = select.value as "admin" | "member";
    if (!(await attempt(async () => setList(await api().setMemberRole(m.id, role))))) select.value = m.role;
  }

  async function invite(email: string) {
    try {
      const next = await api().invite(email);
      setList(next);
      const sent = next.invitations.find((i) => i.email_address.toLowerCase() === email.toLowerCase());
      if (sent) undoAdd(`Invited ${email}`, async () => {
        await api().deleteInvitation(sent.id);
        setList({ ...list(), invitations: list().invitations.filter((i) => i.id !== sent.id) });
      });
    } catch (e) {
      return errorText(e);
    }
  }

  const remove = (m: Member) => removeItem(m, (update) => setList({ ...list(), members: update(list().members) }),
    { title: `Remove ${m.name} from ${props.store.workspaceName}?`, body: "They lose access to its notes, tasks and calendar. What they added stays.", action: "Remove" },
    () => withUnopenedKeys(`Remove ${m.name} from ${props.store.workspaceName}?`, "Remove anyway", (go) => api().removeMember(m.id, go)).then((done) => { if (!done) throw new Superseded(); }));

  const withdraw = (i: Invitation) => removeItem(i, (update) => setList({ ...list(), invitations: update(list().invitations) }),
    { title: `Withdraw the invite to ${i.email_address}?`, body: "The link in their email stops working.", action: "Withdraw" }, () => api().deleteInvitation(i.id));

  return (
    <>
    <div class="group">
      <h2>Members</h2>
      <SettingsList items={loaded()?.members} error={error()} retry={load} empty="No members" label="Members">{(m) => (
        <Row label={m.you && m.name !== "You" ? `${m.name} (you)` : m.name} hint={m.email_address}>
          <div class="row">
            <Show when={owner() && m.role !== "owner"} fallback={<span class="chip">{ROLES[m.role] || m.role}</span>}>
              <select aria-label={`Role of ${m.name}`} value={m.role} onChange={(e) => setRole(m, e.currentTarget)}>
                <option value="member">{ROLES.member}</option>
                <option value="admin">{ROLES.admin}</option>
              </select>
            </Show>
            <Show when={manager() && m.role !== "owner" && !m.you}>
              <Button size="sm" variant="outline" onClick={() => remove(m)}>Remove</Button>
            </Show>
          </div>
        </Row>
      )}</SettingsList>
      <For each={list().invitations}>{(i) => (
        <Row label={i.email_address}>
          <div class="row">
            <Chip tone="warn">Invited</Chip>
            <Show when={manager()}><Button size="sm" variant="outline" onClick={() => withdraw(i)}>Withdraw</Button></Show>
          </div>
        </Row>
      )}</For>
      <Show when={manager()}>
        <AddRow label="Invite by email" placeholder="sam@company.com" type="email" submit="Invite" onAdd={invite} />
      </Show>
    </div>
    <Show when={loaded()}>
      <Agents store={props.store} agents={list().agents ?? []} manager={manager()} onList={(next) => { setList(next); props.store.takeMembers(next); }} />
    </Show>
    </>
  );
}
