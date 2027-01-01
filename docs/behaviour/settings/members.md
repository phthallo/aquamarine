# Members

## Summary

The "Members" group, on the "Workspace" tab of Settings, lists the people in the workspace and the invitations that have not been accepted. Admins and the owner can invite someone by email address, withdraw an invitation and remove a member. Other members see the list and nothing else. Settings and its tabs are described in [preferences](preferences.md); creating, joining and deleting a workspace is in [workspaces](../start/workspaces.md).

Under it, an "Agents" group lists the workspace's AI agents. A member with "Use AI" on can add one, assign it tasks, and change or delete their own; see [Agents](#agents).

Unlike preferences, this group is not queued. Each action goes straight to the server and waits for its answer; the list changes only after the server accepts. When the server cannot be reached the action fails with an error note and nothing is kept.

Each member row shows the name (with " (you)" after the user's own), the email address as a hint, and a chip with the role: "Member", "Admin" or "Owner". Each invitation row shows the email address and a chip "Invited". The roles are owner, admin and member: the owner and admins manage the workspace's people and settings, and members do not ([preferences](preferences.md)).

Above the group, under the workspace and its folder, a "Files" row shows how much of the workspace's file storage its attachments take, from the member list's `files`: "1.2 GB of 5 GB used", counted in units of 1024 as the server counts its limit. Above 80% of the limit a thin bar in the warning colour shows under the text. Every member sees it. It is read when the tab opens, and is left out offline or when the read fails.

## The simple case

An admin opens Settings, then "Workspace". Under "Invite" they type `sam@company.com` and press "Invite". A row for the address appears with the chip "Invited", and an invitation email is sent. The field is cleared. The invited person joins when they accept: if they already have an Aquamarine profile, the invitation shows in their workspace menu with "Join" and "Decline" buttons; otherwise they follow the link in the email.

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

Opening the Workspace tab reads the member list. Until it arrives the group shows a "Loading" row and no buttons, because the user's role is not yet known. If the read fails the group shows a "Failed to load" row with the reason and a "Try again" button. The member list shows 8 entries a page, with a pager under it when there are more ([preferences](preferences.md#paging-in-lists)).

Which controls show depends on the user's role, read from the list: with "admin" or "owner" the user sees "Remove" on every other member who is not the owner, "Withdraw" on each invitation, and the "Invite" row. With "member" none of these show.

### Ending at once

Pressing "Invite" with an empty field does nothing: the browser asks for an address. An address the browser's check rejects is not sent. Cancelling the removal or withdrawal confirmation changes nothing.

### Becoming extended

Typing an address makes the field dirty. Nothing is sent until "Invite" or Enter. While a request is in flight there is no spinner; the list stays as it was until the answer arrives.

### While extended

The user can keep typing, and can use the rest of Settings. The list does not refresh by itself; a change made by someone else shows the next time the tab is opened.

### Finishing

**Invite.** The address is trimmed and sent. The server compares it without regard to case and stores it in lower case. Every address that is not a member yet gets a pending invitation and an email, including people who already have a profile; they join only when they accept ([email](../external/email.md)). Inviting an address that already has a pending invitation reuses that invitation and sends the email again, unless it was sent in the last 10 minutes. A member creates or emails at most 20 invitations an hour; past that the server refuses with "You can send 20 invitations an hour. Try again later." and an error note shows it. Inviting someone who is already a member changes nothing and sends no email. The list is replaced by the server's list and the field is emptied. If the server refuses the address, an error note shows "That email address does not look right." and the address stays in the field.

**Withdraw.** Asks `Withdraw the invite to <address>?` with the body "The link in their email stops working." and the buttons "Withdraw" and "Cancel". On accepting, the row disappears when the server accepts.

**Remove.** Asks `Remove <name> from <workspace name>?` with "Remove" and "Cancel". On accepting, the row disappears when the server accepts. The owner cannot be removed (no button shows; the server also refuses with "The owner cannot be removed."). The user cannot remove themselves from here. The removed member's keys for encrypted collections are deleted, and those collections are listed to be re-keyed ([approve a device](../encryption/approve-a-device.md)). When the member gave another member the current key of an encrypted collection and that member's devices have not opened it yet, the server refuses with "<n> encrypted collections have a key the other members' devices haven't opened yet. They open it the next time they use the app.", with `code` "unopened_keys" and the number as `count`. Once the giver is gone, those devices no longer trust that key, so the collection stays unreadable to them until it is re-keyed. The app then opens a second dialog with the same title and its own body, with the server's `count`: "<n> encrypted collections have a key you shared that other members haven't opened yet. If you go now, they lose access to those collections until someone shares the key again." (in the singular for one), with "Cancel" (outlined, focused) and "Remove anyway" as plain red text; "Remove anyway" sends the request again with `confirm_unopened_keys`, and Cancel leaves the member in place. Leaving and deleting one's own account are refused the same way, and the app asks the same way ("Leave anyway"; "Delete anyway" in the account dialog).

**Role.** The owner sees a drop-down labelled "Role of <name>" with "Member" and "Admin" in place of the role chip on every other member's row. Choosing one sends it at once; the list is replaced by the server's list. If the server refuses, an error note shows and the drop-down goes back to the old role. The owner's own role cannot be changed, and no one else can change a role: the server answers "Only the workspace owner can change roles."

**Leave.** Once the list has loaded and names the user as a member other than the owner, a group under the others has one quiet red button, "Leave <workspace name>". It asks `Leave <workspace name>?` with the body "You lose access to its notes, tasks and calendar. What you added stays." and the buttons "Leave" and "Cancel". On accepting, the app first sends the changes still waiting to go; while any are left (the server cannot be reached, say) an error note says "1 change hasn't synced yet. Try again once it has." (or "N changes haven't …") and nothing else happens, since leaving drops them. Changes that wait in another window count too, also those it couldn't keep on the device. Captures that aren't in a note yet stop it with "1 entry isn't in your notes yet. Try again once it is, or discard it on Today." (or "N entries aren't …"). When the device doesn't answer within 3 seconds, the note says "This device couldn't check for changes that haven't synced yet. Restart Aquamarine, then try again." When it can't read its changes at all, the question adds "Any changes that haven't synced yet are deleted too, as this device couldn't check for them." and leaving goes ahead. If the question didn't say so, the note says "This device couldn't check for changes that haven't synced yet. Restart Aquamarine to check again, or try again to delete any there are." Those that the app still knows of stop it as before. Files that aren't uploaded yet stop it the same way: "1 file hasn't uploaded yet. Try again once it has, or discard it." (or "N files haven't …"). A damaged file has no row to discard it with, so it doesn't stop the user: the question adds "1 file that hasn't uploaded yet is damaged, so it's deleted too." (or "N files that haven't …"), and leaving deletes it from the device. One that the question didn't name stops it: "1 file that hasn't uploaded yet is damaged. Try again to delete it too." Files and text that wait in write boxes, [kept on this device](../shell/composer.md#unsent), don't stop the user either: the question adds "1 file or text that you haven't sent is deleted too." (or "N files and texts that you haven't sent are deleted too."). When the question didn't name them, the note is "You have files or texts that you haven't sent. Try again to delete them too." Damaged changes work the same way, with "This device can't open some changes that haven't synced yet, so they're deleted too." and "This device can't open some changes that haven't synced yet. Try again to delete them too." So do encrypted captures that aren't in a note yet, once the server has answered that this device doesn't have their key. A file whose encryption key this device doesn't have stops it as well: "This device can't open 1 file that hasn't uploaded yet. Check that the device is approved and try again, or sign out to delete the file." Until the server has said which keys the device has, as when it is offline, the note is "This device can't open 1 file that hasn't uploaded yet. Try again once you're online." When the server answered with an error, its message takes the place of the last sentence, such as "The server had a problem. Try again in a minute." A device that can't list its files works as for changes, with the same words about "files that haven't uploaded yet". A file that only another window holds, as when the device was too full to keep it, stops it with "Another window has 1 file that hasn't uploaded yet. Upload or discard it there, then try again." (or "N files that haven't …"). A window that doesn't answer within 3 seconds, such as a frozen one, and may have something unsent for this workspace stops it with "Another window with <workspace> open didn't answer. Close it, then try again, or try again with it open to delete anything it hasn't synced or uploaded yet." Several are counted by the workspace they have open: "2 other windows with <workspace> open didn't answer. Close them, …" One with no workspace open, or from an earlier version, is called "Another window". One from an earlier version stops it even if it answers, as it only answers for files. In the desktop app it is the launcher, which can't be closed: "The launcher didn't answer. Restart Aquamarine to check again, or try again to delete anything it hasn't synced or uploaded yet." The next time, while that window is still open, the question adds "Anything another window with <workspace> open hasn't synced or uploaded yet is deleted too, as it didn't answer." (or "Anything 2 other windows with <workspace> open haven't …"). Only what is unsent for the workspace being left is deleted. A window that has another workspace open isn't named and doesn't stop it, unless it still has something for this one. Then both texts add this one's name: "Anything another window with <other workspace> open hasn't synced or uploaded yet in <workspace> is deleted too, as it didn't answer." A window that closes while the app waits isn't named either. The app asks the window again, and leaving goes ahead if it still doesn't answer and still has the workspace open that the question named. If another window for this workspace doesn't answer by then, leaving stops as at first. Everything is sent and checked again just before the request goes out: this window's changes and open notes, the other windows, the files and changes on the device, and Android's capture box. So what was added in the meantime stops it too. A change made while the server answers the request can't be sent any more, and a note says "1 unsent change for <workspace> was dropped because you no longer have access." In a browser where windows can't ask each other, only this window's files count. On Android, what waits in the [capture box](../shell/android-share-and-widget.md) for this workspace stops it too: "1 entry from the phone's box isn't in your notes yet. Try again once it is." (or "N entries from the phone's box aren't …"), "The phone's box has files you haven't saved. Save or clear them there, then try again.", or, when the box doesn't answer, "This device couldn't check for files that haven't uploaded yet. Restart Aquamarine, then try again." Words in the box that weren't saved don't stop it. An entry that can't be added, because the workspace's files are at their limit, its day's note is archived, this device doesn't have the notes' key or the phone has [no key to open it](../shell/android-share-and-widget.md#edge-cases), is treated like a damaged file: "1 entry from the phone's box couldn't be added to your notes, so it's deleted too." and "1 entry from the phone's box couldn't be added to your notes. Try again to delete it too." (or "N entries …"). Changes, files and entries of another person who uses the device stay. Then the app sends `DELETE /settings/membership` (after "Leave anyway", if the server warned of keys other members' devices haven't opened, as under Remove), with the same clean-up as being removed, and moves off the workspace as when a workspace is deleted: to the only workspace left, or to the workspace screen. The owner sees no row; the server also refuses the owner with "The owner cannot leave the workspace. Delete it instead, once it has no other members." Deleting one's own account is under "Sign-in and devices" ([passkeys and devices](passkeys-and-devices.md)).

When a request is refused, an error note shows the server's message for 6 seconds and the list is unchanged. A removed member loses access to the workspace at once; what they had made stays in the workspace.

### Agents

An agent is an AI helper that a member makes for one workspace. Tasks can be assigned to it, and its workflow runs on each task newly assigned to it. It is not a member: it cannot sign in, has no email address, password, token or key, takes no part in sharing or roles, and does not make a workspace of one shared.

**The group.** "Agents" shows under the members once the list has loaded, when the workspace has an agent, the user has "Use AI" on, or an outside agent is signed in for them that can be an orchestrator. Each row shows the agent's name. For the user's own agents the hint is the first line of its instructions, if any, and a "<name> actions" menu holds "Edit" and "Delete". For another member's agent the hint is "Made by <name>", and an admin or the owner sees "Delete".

**Default orchestrator.** Chooses which of the user's agents, outside ones or their own on Auto, leads the work in the channels they turn on, or None; see [the orchestrator](../ai/channels.md#the-orchestrator). The row shows when there is one to choose, and not while notes are end-to-end encrypted. One that is signed out has "Codex is signed out" under the label, and an own agent "Asks first", "Off" or "Scout was deleted".

**Add and edit.** With "Use AI" on, "Add agent" opens a form with "Name" (at most 40 characters), "Model" ("Your default model" or one of the user's models from Settings > AI) and "Instructions" (at most 4,000 characters). "Add agent" or "Save" sends it; a refusal shows in red under the fields and keeps the form. The server refuses a blank name ("Name can't be blank"), one with `/ \ [ ] |` or `#` ("Name can't contain / \ [ ] | or #"), "Memory" ("Name can't be Memory", the title of the member memory note), a name or first word another member or agent of the workspace already goes by ("Someone in this workspace already goes by that name or its first word", so "@name" names one of them), a model that is not the user's ("Model must be one of your models"), and an 11th agent in the workspace ("A workspace can have at most 10 agents. Remove one first."). Only a full sign-in adds, changes or deletes an agent ("Only a full sign-in can add, change or remove agents."); only its maker changes it ("Only the member who made an agent can change it."), and "Use AI" must be on to add one.

**What adding makes.** The agent, a note `System/Agents/<name>` for its memory (left out where notes are end-to-end encrypted), and a workflow "<name>: assigned tasks" owned by the user, on "Ask". It starts when a task is created or changed, only if the task is newly assigned to the agent (see [workflows](../workflows.md#tasks-assigned-to-an-agent)). Renaming the agent renames its memory note, except where notes are end-to-end encrypted.

**Delete.** "Delete" takes the row out at once with an Undo note; when the Undo window ends, the agent, its workflow and its runs are deleted and its tasks are unassigned. Its memory note stays. Leaving the tab sends the delete at once. Removing a member, or a member leaving, deletes their agents in that workspace the same way.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Owner | Sees "Remove", "Withdraw", the "Invite" row and a role drop-down on every other member. | No effect. |
| Admin | Sees "Remove", "Withdraw" and the "Invite" row. | A role changed elsewhere shows only after the tab is opened again. |
| Member | Sees the list only. | Same. |
| Address already has a profile | A pending invitation and an email, as for any address; the person sees "Join" and "Decline" in their workspace menu. | Not applicable. |
| Address already invited | The pending invitation is reused and the email is sent again, unless it was sent in the last 10 minutes; no second row. | Not applicable. |
| 20 invitations in an hour | The member has had 20 invitation emails sent in the last hour, in any workspace: the server refuses with "You can send 20 invitations an hour. Try again later." and an error note shows it. A workspace whose members have had 20 sent in the last hour is refused with "This workspace can send 20 invitations an hour. Try again later.". Every email counts, one sent again included, and deleting or declining an invitation does not give it back. | Not applicable. |
| Address already a member | Nothing changes and no email is sent. | Not applicable. |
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

**Permissions.** Reading the list needs no role. Inviting, withdrawing and removing need "admin" or "owner"; the server answers "Only workspace admins can do that." to anyone else. Only the owner gives or takes the "admin" role. The same rule covers the workspace's other settings: webhooks, connections, extensions, the Ask key and the workspace preferences ([preferences](preferences.md)); the client greys out most of those for a plain member. The member-list buttons are hidden for a plain member. An agent has no role, and these checks never count it ([privacy model](../../privacy-model.md#34-agents-in-member-lists)).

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

**Notifications and webhooks.** An invitation sends an invitation email when it is made, and again when it is sent again more than 10 minutes after its last email. No webhook fires.

**Preferences.** None of the preferences change this group. A new member starts with the default value of each of their own preferences ([preferences](preferences.md)).

## Edge cases

- **The only owner.** The owner row has no "Remove". The server refuses to remove an owner.
- **Own row.** The user's own row has no "Remove" even for an admin.
- **Same address twice.** Inviting an address that already has a pending invitation shows one row and sends the email again, unless it was sent in the last 10 minutes.
- **Invitation accepted.** An accepted invitation leaves the pending list and the person shows as a member the next time the tab is opened.
- **Email delivery.** The invitation row appears whether or not the email is delivered. The client cannot tell.

## Open questions and verification

- **Not confirmed:** what a removed member sees if they have the workspace open; whether a pending invitation expires.
- Kept tests: `crates/aquamarine-contract/tests/cases/settings.rs` cases "settings/members-and-invitations", "settings/members-managed-by-admins-only", "settings/members-owner-stays", "settings/members-roles-set-by-the-owner", "settings/members-removed-tokens-signed-out", "settings/members-leave", "settings/profile-delete", "settings/invitations-check-the-address", "settings/invitations-are-limited" and "settings/invitations-mail-the-address"; `crates/aquamarine-contract/tests/cases/agents.rs` cases "agents/not-members", "agents/managed-by-their-owner" and "agents/assignment-starts-their-workflow". Client: `clients/app/test/settings.test.tsx` "locks workspace settings for a plain member and lets the owner set roles" covers the role drop-down only.

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
