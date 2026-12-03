# Members

## Summary

The "Members" group, on the "Workspace" tab of Settings, lists the people in the workspace and the invitations that have not been accepted. Admins and the owner can invite someone by email address, withdraw an invitation and remove a member. Other members see the list and nothing else. Settings and its tabs are described in [preferences](preferences.md); creating, joining and deleting a workspace is in [workspaces](../start/workspaces.md).

Unlike preferences, this group is not queued. Each action goes straight to the server and waits for its answer; the list changes only after the server accepts. When the server cannot be reached the action fails with an error note and nothing is kept.

Each member row shows the name (with " (you)" after the user's own), the email address as a hint, and a chip with the role: "member", "admin" or "owner". Each invitation row shows the email address, the hint "Invited" and a chip "pending".

## The simple case

An admin opens Settings, then "Workspace". Under "Invite" they type `sam@example.com` and press "Invite". If that address already has an Aquamarine profile, the person is added at once and appears in the list with the role "member". Otherwise a row for the address appears with the chip "pending", and an invitation email is sent. The field is cleared.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Listed
    Listed --> Typing: type an address
    Typing --> Waiting: Invite or Enter
    Waiting --> Listed: server accepts (list replaced, field cleared)
    Waiting --> Typing: server refuses (error note, address kept)
    Listed --> Confirming: Remove
    Confirming --> Waiting: confirm
    Confirming --> Listed: cancel
    Listed --> Waiting: Withdraw
```

### Starting

Opening the Workspace tab reads the member list. Until it arrives the list is empty and no buttons show, because the user's role is not yet known. If the read fails an error note shows and the group stays empty.

Which controls show depends on the user's role, read from the list: with "admin" or "owner" the user sees "Remove" on every other member who is not the owner, "Withdraw" on each invitation, and the "Invite" row. With "member" none of these show.

### Ending at once

Pressing "Invite" with an empty field does nothing: the browser asks for an address. An address the browser's check rejects is not sent. Cancelling the removal confirmation changes nothing.

### Becoming extended

Typing an address makes the field dirty. Nothing is sent until "Invite" or Enter. While a request is in flight there is no spinner; the list stays as it was until the answer arrives.

### While extended

The user can keep typing, and can use the rest of Settings. The list does not refresh by itself; a change made by someone else shows the next time the tab is opened.

### Finishing

**Invite.** The address is trimmed and sent. The server compares it without regard to case. If it belongs to a person who already has a profile, that person is added as a "member" at once and no email is sent; if they are already in the workspace nothing visibly changes. Otherwise an invitation is made and emailed ([email](../external/email.md)). The list is replaced by the server's list and the field is emptied. If the server refuses the address, an error note shows "That email address does not look right." and the address stays in the field.

**Withdraw.** Sends at once, without asking. The row disappears when the server accepts.

**Remove.** Asks `Remove <name> from <workspace name>?` with "Remove" and "Cancel". On accepting, the row disappears when the server accepts. The owner cannot be removed (no button shows; the server also refuses with "The owner cannot be removed."). The user cannot remove themselves from here.

**Role.** The owner sees a drop-down with "Member" and "Admin" in place of the role chip on every other member's row. Choosing one sends it at once; the list is replaced by the server's list. If the server refuses, an error note shows and the drop-down goes back to the old role. The owner's own role cannot be changed, and no one else can change a role: the server answers "Only the workspace owner can change roles."

There is no way to leave the workspace from this group.

When a request is refused, an error note shows the server's message for 6 seconds and the list is unchanged. A removed member loses access to the workspace at once; what they had made stays in the workspace.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Owner | Sees "Remove", "Withdraw", the "Invite" row and a role drop-down on every other member. | No effect. |
| Admin | Sees "Remove", "Withdraw" and the "Invite" row. | A role changed elsewhere shows only after the tab is opened again. |
| Member | Sees the list only. | Same. |
| Address already has a profile | Added at once, no email. | Not applicable. |
| Address already invited | A second invitation is made; there is no duplicate check. | Not applicable. |
| Narrow window | Same. | No effect. |
| Web app or desktop app | Same. | No effect. |
| Encrypted workspace | Same. A new member has no key until a device approves them ([approve a device](../encryption/approve-a-device.md)). | No effect. |
| Token scope | `read:settings` to list, `write:settings` to invite or remove. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | A confirmation dialog treats it as Cancel. Otherwise no effect. | Does not clear the address field. |
| Click outside | A confirmation dialog treats it as Cancel. | No effect on the field. |
| Navigate away | The tab closes; nothing is lost. | The typed address is lost. A request already sent still completes on the server. |
| Switch workspace | The list is read again for the other workspace. | The typed address is lost; a request already sent lands in the old workspace. |
| Window hidden or closed | Nothing to keep. | The typed address is lost; a request already sent completes. |
| Server unreachable | Reading the list fails with an error note; the group is empty. | The action fails with an error note that the server could not be reached. Nothing is queued; the address stays in the field. |
| Signed out | The app returns to sign-in. | Same; the address is lost. |
| Key unavailable | Cannot happen. Membership is not encrypted. | Cannot happen. |
| Changed elsewhere | Shown only after the tab is opened again. | A removal that was already done elsewhere is refused as not found; an error note shows. |
| Deleted elsewhere | A member or invitation already gone: the action is refused as not found, an error note shows, and the row stays until the tab is reopened. | Same. |
| Input changes | No effect. | No effect. |

After any of these the user is left on the Workspace tab, with the list as the server last returned it.

## Interactions with other systems

**Permissions.** Reading the list needs no role. Inviting, withdrawing and removing need "admin" or "owner"; the server answers "Only workspace admins can do that." to anyone else. Only the owner gives or takes the "admin" role. The same rule covers the workspace's other settings: webhooks, connections, extensions, the Ask key and the workspace preferences ([preferences](preferences.md)).

**Encryption.** A new member of an encrypted workspace cannot read sealed notes until a device gives them the key ([approve a device](../encryption/approve-a-device.md)).

**Offline and sync.** Not queued. Offline, the group shows what could be read before, or nothing.

**Other devices and members.** Other members see a new member or a removal when they open the tab again. A removed member is signed out of the workspace on their next request.

**History and undo.** None. A removed member can be invited again. A withdrawn invitation can be sent again.

**Containers.** Members belong to one workspace. Removing someone does not remove them from their other workspaces.

**Archived and locked state.** No interaction.

**Workspace folder.** No interaction.

**Publishing.** No interaction. Published pages stay public after their author is removed.

**Extensions.** An extension with the `read:settings` scope can read the member list.

**AI and MCP.** An MCP client with `write:settings` can invite and remove members.

**Notifications and webhooks.** An invited address without a profile gets an invitation email. No webhook fires.

**Preferences.** None of the preferences change this group.

## Edge cases

- **The only owner.** The owner row has no "Remove". The server refuses to remove an owner.
- **Own row.** The user's own row has no "Remove" even for an admin.
- **Same address twice.** Inviting an address that already has a pending invitation makes a second pending row.
- **Invitation accepted.** An accepted invitation leaves the pending list and the person shows as a member the next time the tab is opened.
- **Email delivery.** The invitation row appears whether or not the email is delivered. The client cannot tell.

## Open questions and verification

- **Looks like a bug: duplicate invitations.** `app/models/invitation.rb` has no uniqueness check on the pending address.
- **Not confirmed:** what a removed member sees if they have the workspace open; whether a pending invitation expires.
- Kept tests: `test/integration/api_settings_test.rb` "members are listed, invited by email and removed by managers only". No kept client test covers this group.

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
