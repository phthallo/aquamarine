# Extension views and widgets

## Summary

An enabled extension adds tabs (views) to the sidebar and widgets to panes, and commands to the palette. Its code runs in a Web Worker inside a sandboxed frame with network and storage removed. It returns HTML; the app cleans it and shows it in a second sandboxed frame. Button presses and form submits go back to the extension as actions. See the [extensions guide](../../extensions/guide.md) and [components](../../extensions/components.md).

## The simple case

With Word count enabled, the user adds the "Word count" widget to a pane. It reads "Open a note to count it." They open a note; it shows "412 words · 2,300 characters · 2 min read", the note title and a button "Count every note". Pressing it runs the command, which stores the total in the extension's settings and opens Settings.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Rendering: open view, widget shown, data changed
    Rendering --> Shown: HTML returned and cleaned
    Rendering --> Fallback: timeout or error
    Shown --> Acting: button or form
    Acting --> Rendering: action returns
    Shown --> Navigating: link inside view
```

### Starting

A view opens from its sidebar entry or palette item, at route `ext/<id>/<view>/<path>`. A widget is added like any widget ([navigation](../foundations/navigation.md)). If the view's extension is not running, the tab says "This tab's extension is not running. Turn it on in Settings → Extensions." Right-click on a view's entry offers "Extension settings".

### Ending at once

Leaving the view discards what is only on screen.

### Becoming extended

Render calls time out at 20 s for views, 5 s for calls, 120 s for commands. Render output is limited to 200 KB, code 512 KB, settings 64 KB. A widget receives its pane size and, if the extension has `read:workspace`, which page is open (`viewChanged` is sent only to those).

### While extended

The frame hides until its first render, so a dark theme does not flash white. Typed form values survive a new render and still save. Actions the frame sends are acted on only right after the person pressed something. A form's data is capped at 256 KB. Pickers (notes, tags, records) ask the app for suggestions, at most 20 per 5 seconds.

### Finishing

HTML is cleaned: widgets forbid forms and inputs; views allow forms, tables and more data attributes and strip `href`; anything that loads a remote resource or runs script is removed. The app fills in icons, note titles, record pills and "mentions" lists itself, so the extension never reads them. Data-changed events make views read again.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Widget | No forms. Gets its tile size. | Resizes with the tile. |
| View | Forms, tables, pickers, charts, sortable lists. | No effect. |
| Extension off | Fallback text. | Turning on renders it. |
| Custom CSS in extensions | Applied when the preference is on. | Restyles live frames. |
| Desktop vs web | Same sandbox; the desktop lists the frame script's hash in its policy. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | Reaches the app (closes things). | Same. |
| Click outside | No effect. | No effect. |
| Navigate away | View closes. | Pending render result dropped. |
| Switch workspace | Frames are rebuilt. | Same. |
| Window hidden or closed | Nothing to keep. | Unsaved form text is lost. |
| Server unreachable | Calls to the server fail with an error shown in the view. | Same. |
| Signed out | Extensions stop. | Same. |
| Key unavailable | Records show "Unavailable". | Same. |
| Changed elsewhere | The view reads again after a feed change. | Typed text is kept. |
| Deleted elsewhere | "This <item> is gone." in crud views. | Same. |
| Input changes | No effect. | No effect. |

## Interactions with other systems

**Permissions.** Calls inside the granted scopes work; others are refused. A method list gives each method its scope. A settings call needs none.

**Encryption.** Records of encrypted collections are opened on the device; images are sealed.

**Offline and sync.** Extension records need the server ([records and sync](../foundations/records-and-sync.md)).

**Other devices and members.** Same.

**History and undo.** Crud views offer Undo for a deleted record ([extension records](extension-records.md)).

**Containers.** Per workspace.

**Archived and locked state.** Locked records show "Unavailable".

**Workspace folder.** None.

**Publishing.** None.

**Extensions.** Owned here.

**AI and MCP.** None.

**Notifications and webhooks.** None.

**Preferences.** "Custom CSS in extensions".

## Edge cases

- Globals that reach past the API are removed before extension code runs. Code that declares the runtime's own top-level names still runs.
- An unknown icon name draws nothing.
- Widget overflow menus survive cleaning.

## Open questions and verification

- Whether Escape inside the frame closes things on every platform: Not confirmed.
- Kept tests (`clients/app/test/extensions.test.tsx`): "answers calls inside the granted scopes and refuses the rest", "tells only extensions with read:workspace which page is open", "gives widgets their pane's size and an overflow menu that survives cleaning", "draws nothing for an icon name it does not know, including object built-ins", "keeps per-extension settings and opens routes only from a command", "runs the extension's code against the same checks", "switches between a view's paths in the same frame, keeping the old page until the new one is in", "fills in the pickers, sortable lists, charts and shortcuts the cleaned HTML marks", "keeps what the person is typing when a new render arrives, and still saves it", "cleans a view's HTML down to the forms and tables extensions build with", "lists the notes, tasks, events and records that link a record in the extension's view without the extension reading them", "removes the globals that reach past the API before the extension runs", "runs extension code that declares the same top-level names as the runtime, which it cannot reach", "lists the frame script's hash in the desktop app's policy", "strips anything that would load a remote resource or run script from widget HTML".

Verified against Aquamarine commit `ba9253823ccf652c3214136bd6a4aac52cfe8c6c`.
