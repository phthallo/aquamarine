# Theme

## Summary

The "Appearance" tab in Settings changes how the whole app looks. The group headed "Theme" holds the presets (a colour palette or a full style). Below it, the group "Customise" has three rows that each open a subpage: "Colours and shape" (overrides for individual colours and the corner radius), "Saved themes" (themes that can be applied, exported and imported) and "Custom CSS", which is described under "Custom CSS". Subpages are described in [preferences](preferences.md#subpages). Every change is applied on this device as soon as it is made and saved in the background, so the app itself is the preview. There is no Save button for the live theme.

The theme, saved themes and custom CSS are each member's own preferences: a member's choice changes only their app, and any member can change them, not only owners and admins ([preferences](preferences.md)). A page a member publishes takes a copy of that member's look when it is published, and their custom CSS when the page's "Use my custom CSS" box is on ([publishing](../notes/publishing.md)). Settings and its tabs are described in [preferences](preferences.md). Font, density, panels and widgets are the rows above the "Theme" group and are not part of a preset.

The theme has four parts. The presets are in the "Theme" group on the tab. "Colours and shape" and "Saved themes" (with a row for each saved theme) are subpages opened from the "Customise" group. A sample card ("Page title", "Muted text and a link", "Button", "Raised surface") on the "Colours and shape" subpage shows the colours.

## The simple case

The user opens Settings, then "Appearance", and finds the "Theme" group. Its "Colours" group of presets starts with "System", "Light" and "Dark", and the named palettes follow. They click a card and the whole app changes colour at once. A row of variant buttons appears under the groups if the palette has more than one. Nothing else needs to be done; the choice is saved.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Shown
    Shown --> Shown: click a preset, variant, Apply or Reset (commit at once)
    Shown --> Previewing: drag in a colour picker
    Previewing --> Shown: picker closes (commit)
    Shown --> Dirty: type in a colour or radius field
    Dirty --> Shown: focus leaves or Enter (commit)
    Shown --> Confirming: Import with custom CSS, Apply that replaces custom CSS, or Delete
    Confirming --> Shown: confirm or cancel
    Shown --> Reverted: server refuses
    Reverted --> Shown: error note, theme goes back
```

### Starting

**Presets.** Two groups of cards: "Colours" (palettes) and "Styles" (palettes that also set their own font or frame colour). "System", "Light" and "Dark" are the app's own colours, and "System" follows the device. Each card draws the variant small, as the app draws it: the frame, a panel, a grey button and the accent button. It shows the variant in use, or of the variant that choosing it would apply (light or dark, following the current scheme). The card for the family in use is pressed. Clicking a pressed card does nothing. Clicking another card applies that family's variant for the scheme on screen.

When the family in use has more than one variant, a row of buttons for its variants shows below the groups, labelled with the variant's name. Clicking one applies it.

A preset sets the theme (light, dark or system), the accent colour, and for styles also the style CSS. The Font, density, text size and panels settings and custom CSS are kept. Hint: "Styles also change the font or frame colour." TUI and Retro set their own font; Aubergine and Aubergine Dark set the frame colour. Every other colour the app draws (the frame, button faces and their darker lower edges, the selected state, focus rings) is worked out from the preset's colours so that text keeps 4.5:1 and edges and rings keep 3:1 (`keysTokens` in `clients/app/src/theme.ts`, checked by `clients/app/test/keys_contrast.test.ts`).

**Panels.** "Separate" (the default) draws each pane and the Notes panel as a rounded panel on the frame, 8 px apart. "Joined" keeps the same frame, header and footer but joins the panes into one rounded panel with 1 px lines between them. Phones run edge to edge either way.

**Colours and shape.** A "Light" / "Dark" switch picks the scheme the fields edit, with the hint "A blank field keeps the theme's own value." It starts on the scheme currently showing, so with the theme on "system" it starts on whichever the system uses. Editing the other scheme changes nothing on screen, and its blank fields show no placeholder. There is one row per token: "Background", "Surface", "Raised surface", "Border", "Text", "Muted text", "Accent", "Text on accent" and "Corner radius". Colour tokens have a colour picker and a text field; "Corner radius" has only a text field. The text field shows the computed value as a placeholder. Hovering a row's name shows the CSS variable, such as `--bg`. A "×" button ("Reset") appears when an override is set. Under the preview, when "Text" or "Muted text" on "Background", or "Text on accent" on "Accent", falls below 4.5:1, a warning names each pair and its ratio, such as "Hard to read: Text on Background is 1.5:1. Aim for at least 4.5:1." Saving is not blocked.

**Saved themes.** Hint: "A theme keeps the preset, accent, font, density, panels, colours and custom CSS." A name field (placeholder "Name", at most 60 characters), "Save current", "Import" and "Export…". With none saved, the list reads "No saved themes". Each saved theme shows as a row with its name and a description such as "dark · blue · sans · 2 overrides · custom CSS" (a theme with a style also lists "<style> style"), an "Apply" button and a menu button, labelled "<name> actions", holding "Export…" and "Delete".

### Ending at once

Typing in a field and leaving it with the same text sends nothing. Clicking the pressed preset card sends nothing. "Save current" does nothing while the name is blank (the button is disabled). Opening the colour picker and closing it on the same colour saves the same value.

### Becoming extended

Dragging inside a colour picker applies the colour to the app and to open extension views at once, without saving. The saved value stays the old one until the picker closes. Typing in a text field changes nothing until it commits.

### While extended

The app shows the previewed colour. Other tokens and the rest of the screen work normally. Closing the picker commits the last colour shown.

### Finishing

Committing a token writes the whole set of overrides for the scheme on screen, so one write is queued and sent in the background ([records and sync](../foundations/records-and-sync.md)). An empty text field removes the override. The values accepted are hex colours, `rgb()`, `hsl()` and similar colour forms for colour tokens and a length such as `10px` for Radius. Anything with other characters is dropped when the theme is read, so a rejected value does nothing.

When the server refuses the write, the theme goes back to the server's version and an error note shows for 6 seconds.

**Save current.** Stores the preset, accent, font, density, panels, colours and custom CSS under the typed name and clears the field. A name already used is replaced without asking.

**Apply** on a saved theme replaces the live theme with the saved one: preset, accent, font, density, panels, colours and custom CSS. A saved theme without custom CSS leaves the live custom CSS as it is. When both have custom CSS and they differ, it asks first: `Replace your custom CSS with the CSS of "<name>"?` with "Apply" and "Cancel"; "Cancel" changes nothing.

**Export** ("Export…" next to "Import" exports the current look under the typed name, and "Export…" on a row uses that row's name) saves a file named `<name>.theme.json` ("Theme.theme.json" if the name field is blank), with the name's characters `\ / : * ? " < > |` replaced by `-`. The note "Saved <file>" shows. The file holds the format name `aquamarine-theme`, version 1, the name, the look, the colours, the CSS and the style.

**Import** opens a file picker for `.json`. A theme with custom CSS asks first: the title is `Import "<name>" with its custom CSS?`, the body is "Custom CSS can restyle or hide any part of the app, and load images or fonts from the web." (followed by "It replaces your custom CSS." when the live custom CSS is set and differs), the buttons are "Import" and "Cancel". On accepting, or when the file has no CSS, the theme is applied and added to the saved themes, and the note "Imported <name>" shows. A file that is not a theme shows an error note with the reason and changes nothing. Importing applies the theme at once, as Apply does: a file without custom CSS leaves the live custom CSS as it is.

**Delete** (in the row's menu) asks `Delete the theme "<name>"?` with "Delete" and "Cancel"; it removes only the saved copy.

### Custom CSS

"Custom CSS" is a subpage of the "Appearance" tab (route `settings/appearance/custom-css`), opened from the "Customise" group. It holds a text area labelled "CSS", in the monospace font, at least 6 lines tall and growing with its text up to 30, with an example rule as its placeholder. Its hint is "Loads after the theme's colours. Variables: --bg, --surface, --surface-2, --line, --ink, --ink-2, --accent, --accent-ink, --radius, --font." While typing, a line under it names the first unclosed `{`, `}` without a `{`, unclosed comment or unclosed string, with its line number (such as "Line 3: { not closed with }"); the CSS is still saved. It commits when focus leaves it, holds at most 20000 characters, and is each member's own: any member can change it, and it does not change for anyone else. It is applied on top of the colours and the preset's style, as a stylesheet attached to the page. Below it, the switch "Apply it to extension views and widgets" decides whether extension views also get it; extension tabs and widgets always follow the theme.

## Modifiers

| Variant | Set at the start | Changed while extended |
|---|---|---|
| Theme "system" | The scheme follows the operating system; the fields edit the scheme in use. | A change of the system scheme while the tab is open changes which scheme the fields edit. Not confirmed. |
| Theme "light" or "dark" | The fields edit that scheme. | No effect. |
| Colour picker versus text field | The picker previews while dragged and commits on close; the text field commits on leaving. | No effect. |
| Narrow window | Same. | No effect. |
| Web app | Same. Export downloads a file. | No effect. |
| Desktop app | Same. Export opens a save dialog. The theme is also written to the workspace folder. | No effect. |
| Encrypted workspace | Same. The theme is not encrypted. | No effect. |
| Member, admin or owner | Same for all: the theme, saved themes and custom CSS are each member's own. | No effect. |
| Token scope | `write:settings` is needed to change the theme. | No effect. |

## Cancel and interrupt

| Event | Before extended | While extended |
|---|---|---|
| Escape | No effect on the tab. A confirmation dialog treats it as Cancel. | A text field keeps its text. A colour picker closing by Escape reverts the preview in the browser; whether the app does too is not confirmed. |
| Click outside | No effect. A confirmation dialog treats it as Cancel. | Commits a text field. Closes a colour picker and commits it. |
| Navigate away | The tab closes; nothing is lost that was committed. | A previewed colour that was never committed is applied again from the saved theme when the preferences are next read. Not confirmed. |
| Switch workspace | The other workspace's theme is applied. | An uncommitted preview or typed text is lost, and so is a committed change still queued ([records and sync](../foundations/records-and-sync.md#cancel-and-interrupt)). |
| Window hidden or closed | Nothing to keep. | Hiding commits a focused text field. Closing loses an uncommitted one; a queued change is kept and sent next time. |
| Server unreachable | No effect. | The theme changes on this device and the write waits in the outbox. Export and import still work. |
| Signed out | The app returns to sign-in. | Uncommitted input and queued changes are lost. |
| Key unavailable | Cannot happen. The theme is not encrypted. | Cannot happen. |
| Changed elsewhere | The theme on screen changes at the next sync. | The fields may redraw while the user is typing. Not confirmed. |
| Deleted elsewhere | Cannot happen. Saved themes are part of the preferences; deleting one elsewhere removes its row at the next sync. | Same. |
| Input changes | No effect. | No effect. |

After any of these the user is left on the Appearance tab (or the subpage they were on) or the screen they chose, with the theme either as it was or as committed.

## Interactions with other systems

**Permissions.** Every member can change their own theme, saved themes and custom CSS; no role is needed. A token needs `write:settings`.

**Encryption.** No interaction. The theme is stored readable.

**Offline and sync.** Theme changes apply on this device at once and are queued like any preference. A theme changed on another device is picked up at the next sync and applied without reloading.

**Other devices and members.** All of a member's devices show the same theme; other members keep their own. The last write wins. The exception is a device with the e-ink look on (below): it shows the e-ink look instead, and the member's other devices keep the theme.

**E-ink look, motion and bold text.** Three settings belong to one device and are not synced: the e-ink look, motion and bold text (`localStorage` keys `aquamarine.eink-look`, `aquamarine.motion`, `aquamarine.bold-text`). They are on the "E-ink display" subpage (route `settings/appearance/eink`), the fourth row of the "Customise" group: the line "Set per device.", then four switches, "E-ink look" (hint "Black and white, with larger buttons."), "Motion" (on by default), "Bold text" and "Handwriting", which is the switch of Settings › AI › While writing ([handwriting](../notes/handwriting.md#turning-it-on)). On a device that can vibrate (the Android app, or a touch browser with `navigator.vibrate`) and without the e-ink look, a fifth switch, "Vibrate when picking things up" (on by default, `localStorage` key `aquamarine.haptics`), sits between "Motion" and "Bold text" ([drag and drop](../foundations/drag-and-drop.md#haptics)). Each change applies at once. While the system asks for reduced motion, the "Motion" switch is off and disabled, with the hint "Off while your system reduces motion." While the e-ink look is on it is off and disabled too, with the hint "Off while the e-ink look is on.", and nothing moves, whatever the stored setting says; the stored setting stays as it was and counts again once the look is off. While the e-ink look is on, the "Theme" group starts with the line "The e-ink look is on here. Other devices use this theme."; the presets can still be picked, and they change the member's other devices. Their cards then show only an outline and the name, without the colour swatches. With the e-ink look on, the app is black on white whatever the theme: the theme, colour overrides and preset CSS are set aside on that device, custom CSS still applies on top, and every colour is one of 16 greys. Selected and current items show a black outline and heavier text instead of a tint; a tab, a widget's tab and the sidebar's icons take a light grey fill instead, as their pane is already outlined. The row that the arrow keys or the pointer have reached in a menu or a list, such as the search results or an editor's suggestions, has a thin black outline. Links are underlined, tags and projects keep apart by the shape of their dot (circle, square, diamond, triangle and outlined shapes), and icon buttons, buttons, fields and rows are 56 px tall (small buttons 52 px), and the smallest text is 15 px. Everything else that is pressed takes a tap in an area at least 48 px high and wide, with a mouse too: links, ticks and "+N" keep their drawn size, and a task's row gives its tick room so that the area ends halfway to the title. A link inside running text, and a calendar block that the next one cuts short, stay smaller. With motion off, nothing on the page moves: theme changes switch at once, scrolling to an item jumps, and spinners stand still. The system's reduced-motion setting does the same. Bold text makes body text heavier on its own, with or without the e-ink look. Progress bars and chart bars are outlined, with a black fill for the part done. Extension frames get the same look: avatars are outlined circles, note and record links are underlined instead of tinted, the current extension tab has a black hairline under it, and category dots get the same shapes as tags. The buttons in the tab strip and the panes' headers are 48 px, and so is a tab's close button. The selected tab always shows its close button, and a tab keeps room for it, so the title never runs under it.

**Text size.** "Text size" on the "Appearance" tab (preference `text_size`: `default`, `large`, `larger`) belongs to the member, like the theme, and follows them to every device. It applies at once. It multiplies every text size by 1.15 or 1.3, and with it the line heights and the heights of rows, buttons, fields, bars, tabs and short calendar blocks. Touch targets keep at least 44 px. It works with the e-ink look, whose own sizes it multiplies, and on top of the browser's zoom and the system's text size. A pane or widget changes to its compact layout at a width that much larger, and the calendar shows fewer days in a pane where the columns get too narrow. Notes, chat answers and extension views and widgets follow it. The cards and labels on a canvas do not: a card's box is saved in pixels and shared, and handwriting is drawn over its words, so a canvas is enlarged with its own zoom; the bars and menus around it follow. A saved theme and a preset leave the text size as it is. Printing the page, an exported note and a published page keep the usual size (`--text-scale` in `clients/app/src/styles/application.css`, `clients/app/src/text_size.ts`).

**Layout with the e-ink look.** Other changes follow from a panel that has no hover and redraws slowly. Layout follows the window's shape, not a device setting, so turning the tablet changes it at once.

- Each pane and the Notes panel have one black outline. Joined panes share one, with a single line between two panes. A pane with one widget shows its title in bold with no fill.
- A pane's header buttons fold into its ⋯ button when the header is under 340 px wide.
- In the Matrix layout, a long group title takes a second line and "+" stays beside it.
- Beside a small month, each coming item's title has a line of its own.
- The star on a note in the page tree shows only on starred notes; "Star" and "Unstar" stay in the row's menu.
- The narrow-window drawer covers the page in white, with a black line on its edge.
- In a landscape window under 1280 px wide there is no tab strip; the screen shown fills the pane, and the button that collapses the sidebar sits near the bottom of the sidebar's icon column.
- On the Notes screen the sidebar's Notes panel closes, as the screen shows the notes itself, and a Notes link shows in the sidebar's icon column. Neither is saved to the member's sidebar preference. The collapse button is hidden there, as the panel can't open.
- The task lists and an open note show a bar under the pane with "Previous", "Page N of M" and "Next" while they are longer than the pane. A page ends on a whole row or line, and the next one starts with the row or line after it; the rest of the pane stays white. A picture, a table row or a control that would be cut goes to the next page whole, and only something taller than the pane is cut, with the next page going on where it was cut. Page Up and Page Down turn the page, and Home and End go to the first and the last one, except in a field, in the text being edited and on a row of a list, where they keep their own use. A finger can still scroll; the pane then comes to rest on a whole line, and a page starts there. What a note does besides is in [page editor](../notes/page-editor.md). No page bar shows while a sheet or dialog, such as Capture, the drawer or a phone's search is over the page, and none in a pane too low for a row with its second line, which scrolls instead. In a pane under 360 px wide its buttons are only their arrows.
- Today's timeline has the same bar. In one column Today's note stays above the bar, and a page is what the note leaves of the pane; rows that don't fit there are under the note and start the next page. The timeline's rows are at least 48 px high. "Needs you" has no bar.
- The calendar's hours are at least 56 px high. With "Fit day" on, the hours that fit show at once and a bar under the grid reads "Earlier", the hours shown, and "Later"; it opens on the page with the current hour. Held on its side, Week gives each day a column of at least 140 px, and a second bar beside the hours reads "Earlier days", the days shown ("Mon to Thu"), and "Later days"; it opens on the page with the day gone to, and both bars' buttons are only their arrows where a bar is under 360 px wide. An event that a page of hours cuts has its name on each page it is on, where a line of it fits. Held upright, the calendar opens on 3 days until a view is picked in that session. A day's daily note button is 48 px.
- The ticked and open boxes of a note in Read mode are black: an outline, filled with a white tick once ticked.
- In a note, the Read, Edit and Source switch shows its names beside the icons, and "Add property" is only its icon outside the phone layout. "Writing mode" and "Publish" move from the note's toolbar into its options menu. In the phone layout, a link above the note's title goes back to its folder in the Notes gallery, or to Notes.

**Turning the e-ink look on at start.** When the Android app starts on a device whose manufacturer or brand contains "ratta" or "supernote" (case ignored; the exact strings are not confirmed on a device yet), it turns the e-ink look on, and shows the note "E-ink look turned on for this device" with "Undo". Undo turns the look off; Ctrl+Z does the same while the change is the latest. On any other device whose screen reports slow updates (the `(update: slow)` media query), the app shows "This looks like an e-ink screen" with "Use e-ink look" instead, and the note stays until a button is pressed; the button turns the look on. The stored motion setting is not changed. Either happens once per device (`localStorage` key `aquamarine.eink-auto`), never when the look is already on, and a later start does not ask again after Undo or a dismissed offer.

**History and undo.** No undo, except for the e-ink look turned on at start (above) and a theme an extension saved (below). A saved theme is the only way to return to an earlier look; "Apply" restores it.

**Containers.** Each member has their own theme and saved themes in each workspace.

**Archived and locked state.** No interaction.

**Workspace folder.** On the desktop app the custom CSS is written to `.aquamarine/theme.css`, and the look (theme, accent, font, density, text size, panels, widgets, colours, style, saved themes, clock, week start, start page) to `.aquamarine/settings.json`. Edits to those files are not read back.

**Publishing.** The theme in use when a page is published (theme, accent, font, density and colours) is copied onto the published page, and the custom CSS too when the page's "Use my custom CSS" box is on. Changing the theme later changes a published page only after it is published again ([publishing](../notes/publishing.md)).

**Extensions.** Extension views and widgets in frames receive the colours and font, and they are updated live while a colour picker is dragged. Custom CSS reaches them only when the extension switch allows it. An extension with the `write:settings:theme` permission (the prompt that turns it on says "add saved themes") can add a theme to "Saved themes" with `theme.save`, from one of its commands or view actions. It never changes the live theme, and never adds custom CSS: the saved theme's CSS is empty, so "Apply" leaves the live custom CSS as it is. A name already saved is refused unless the extension asks to replace it. The note "Saved theme <name>" has "Undo", which removes the theme, or puts back the one it replaced (`clients/app/src/extensions/host.ts`, `theme.save`).

**AI and MCP.** An MCP client with `write:settings` can change any theme preference.

**Notifications and webhooks.** None.

**Preferences.** All of this is the `theme`, `accent`, `text_size`, `theme_tokens`, `theme_style`, `themes`, `custom_css` and `custom_css_in_extensions` preferences, all of them each member's own ([preferences](preferences.md)).

## Edge cases

- **Two schemes.** Overrides are kept per scheme. Editing a colour in light does not change dark. With the theme on "system" the user sees only one scheme at a time.
- **Rejected values.** A value with characters outside the allowed set (anything that could escape the colour) is dropped, so the field goes back to empty after the next read.
- **Import twice.** Importing a file whose name is already saved replaces the saved theme.
- **Saved name collision.** "Save current" with an existing name overwrites it silently.
- **Big CSS.** The server limits custom CSS to 20000 characters; a write over the limit is refused and the theme goes back.
- **Blank "Radius".** Clears the override and the theme's own radius applies.

## Open questions and verification

- **Looks like a bug: there is no accent control.** The accent preference can only be changed by a preset (which resets it to orange) or by the Accent colour override.
- **Not confirmed:** the effect of Escape on the colour picker's preview; what happens to the previewed colour on navigation; whether a field being typed in is redrawn by a change from another device.
- Kept tests, `clients/app/test/settings.test.tsx`: "applies a preset, then overrides and resets one of its tokens"; "picks a preset family in the current scheme, then switches its variant"; "saves the look under a name, brings it back, exports it and imports a file". `clients/app/test/theme.test.ts`: "keeps only known tokens with well-formed values"; "writes one block per scheme, with the system theme following the OS"; "puts the look on the document, with preset CSS between the tokens and custom CSS"; `clients/app/test/eink.test.ts` covers the e-ink look, motion and bold text; `clients/app/test/eink_auto.test.ts` covers turning the look on at start, its Undo and the offer; "resolves the system theme from the OS"; "applies a preset to its own scheme and recognises it afterwards"; "switches preset CSS with the preset and leaves custom CSS alone"; "round-trips a theme through its file and rejects other files". Server: `crates/aquamarine-contract/tests/cases/settings.rs` case "settings/preferences-per-member".

Verified against Aquamarine commit `0bae97d3c16e0db632af3cac9deafc063f4420d7`.
