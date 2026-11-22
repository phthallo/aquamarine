# Extension views and widgets

## Summary

An enabled extension can add widgets to panes, views and commands. Each view gets a palette row and a sidebar entry under the "Extensions" heading, below the app's own entries; it reorders only among the other extension entries. A view opens at the route `ext/<extension>/<view>/<path>`. Each command gets a palette row. The extension's code runs in an embedded JavaScript engine on its own thread, with no network or storage. It returns a tree of the app's own components, not HTML. The app checks the tree and draws it in the person's theme. Pressing a button or submitting a form goes back to the extension as an action. See the [extensions guide](../../extensions/guide.md) and [components](../../extensions/components.md).

## The simple case

With Word count enabled, the user opens the widget tray and adds the "Word count" widget to a pane. It reads "Open a note to count it." They open a note. The widget shows the number of words, characters and the reading time, and a button "Count every note". Pressing it runs the extension's action, which counts every note and stores the total in the extension's settings. The widget then shows "Every note: 1,504 words". The extension also returns the text "1,504 words in 2 notes", which the app shows as a toast. The same command runs from the palette as "Count every note".

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Rendering: widget added, open page changed, data changed
    Rendering --> Shown: tree returned and accepted
    Rendering --> Fallback: timeout, error or invalid tree
    Shown --> Acting: button or form used
    Acting --> Rendering: action returns (commit)
    Acting --> Rendering: action fails (discard)
```

### Starting

A widget is added from the widget tray like any widget ([navigation](../foundations/navigation.md)). Its kind in the tray is the extension's widget name. If the widget's extension is not running, the widget says "This widget's extension is not running."

A widget draws when it is added, when the open page changes, when its tile changes size class, and after each action. It draws for its tile's size: `compact` below 420 px wide, `medium` below 640 px, else `full`. It receives the open page, with its body, when the extension holds `read:notes`, and what the active tab shows when it holds `read:workspace`.

Views and commands: the extension may register them, up to 5 views and 20 commands. A view opens from its sidebar entry or palette row, and draws for the size of the screen area, with the path that follows the view in the route. Until the extension has loaded, the view shows a loading row. If the extension is not running, it says "This view's extension is not running."; if it failed to start, "This view's extension did not start: <error>"; for an unknown view, "This extension has no such view.". A command runs from its palette row, or when a widget button's action has the same name as the command and the widget has no action handler of its own. Each navigation sends the `view` notice to extensions that hold `read:workspace`.

### Ending at once

Removing the widget from the pane discards what it drew.

### Becoming extended

A widget render may take 5 s. An action or command may take 2 min. A render that runs past its deadline is interrupted, and the widget shows an error notice. A render's tree may be at most 200 KB as JSON, 500 nodes and 6 levels deep.

### While extended

The widget keeps showing its last tree until the new one arrives. Text typed into a form in a widget is replaced by the values in the next tree, so an extension that wants to keep typed text must send it back.

### Finishing

The app shows the new tree in place of the old one. An error from `render` or from the tree check shows as an error notice with the message, for example the path of the prop the kit refused. An action's or command's `toast` shows as a toast. Its `go` opens that path in the extension's view: the view that sent the action, or the extension's first view for a widget or command. An extension with no view ignores `go`. A failed action shows its error as an error toast.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Widget | Drawn in a pane. | Redrawn when the open page changes. |
| View | Opens from the sidebar or palette. | Redrawn when synced data changes. |
| Command | Runs from the palette, or a widget button of the same name. | No effect. |
| Extension off | The widget or view says it is not running. | Turning it on draws it. |
| Narrow pane | Drawn for the `compact` or `medium` size. | Redrawn when the size class changes. |
| Desktop or web | Desktop only. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Reaches the app. | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | The widget's drawing is dropped when its pane closes. | A pending answer is ignored. |
| Switch workspace | Extensions stop and start again for the other workspace. | Same. |
| Window hidden or closed | Nothing to keep. | Text typed in a form is lost. |
| Server unreachable | Calls that need the server fail and the widget shows the error. | Same. |
| Signed out | Extensions stop. | Same. |
| Key unavailable | Locked pages are left out of `notes.*`. | Same. |
| Changed elsewhere | The widget draws again after the change feed. | Typed text is replaced by the new tree's values. |
| Deleted elsewhere | `notes.get` fails with "not found". | Same. |
| Input changes | No effect. | No effect. |

The person is left with the widget's last accepted tree, or an error notice in its place.

## Interactions with other systems

**Permissions.** A call outside the manifest's scopes is refused with a message naming the scope. Calls that need no scope are `settings`, `records`, `files` and `workspace.open`.

**Encryption.** Locked notes are left out of `notes.list`, `notes.get` and `notes.search`.

**Offline and sync.** The app answers `notes`, `tasks` and `workspace` calls from the data on this device. Other calls are not answered yet and fail with "<method> is not available in this version of the app yet".

**Other devices and members.** Settings stay on this device.

**History and undo.** None. A toast has no Undo button.

**Containers.** Per workspace.

**Archived and locked state.** Locked notes are not readable by an extension.

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** Owned here.

**AI and MCP.** None.

**Notifications and webhooks.** None.

**Preferences.** None. The "custom CSS in extensions" preference has no effect, because extensions draw no HTML.

## Edge cases

- A widget's `view` is empty unless the extension holds `read:workspace`; its `note` is empty unless it holds `read:notes`.
- An unknown icon name in a tree makes the tree invalid.
- A view's or command's id must be 1 to 40 lowercase letters, digits and dashes.

## Open questions and verification

- Sidebar entries use a generic icon, because the kit has no glyph for most view icons yet.
- Kept tests: `crates/aquamarine-app/tests/ui/extension_views.rs`; `crates/aquamarine-ext/tests/community.rs` `word_count_counts_the_open_note_and_every_note_on_request` and `word_count_keeps_to_the_word_count_in_a_compact_tile`; `crates/aquamarine-ext/tests/sandbox.rs` `a_views_tree_reaches_the_kit_and_its_form_submit_comes_back_to_the_view` and `a_call_outside_the_manifests_scopes_is_refused_before_it_reaches_the_app`.

Verified against Aquamarine commit `90841c9a9cb3f28632056735bdaad637b158a943`.
