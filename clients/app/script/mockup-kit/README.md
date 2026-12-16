# Mockup kit

A design-review tool for mockups made in the running app. It is not part of
the app bundle: nothing imports it, and it is injected into a page by hand.

It puts a small panel on the page. The owner switches between the variants
of each mockup, points at an element or circles an area, and writes a
comment on it. The orchestrator reads the comments back as JSON or text.

## Inject it

The page cannot read local files, so read `mockup-kit.js` and pass its whole
text as the code to run. With Claude in Chrome:

```
mcp__claude-in-chrome__javascript_tool
  action: "javascript_exec"
  tabId:  <the app's tab>
  text:   <the full contents of clients/app/script/mockup-kit/mockup-kit.js>
```

It returns `"mockup kit loaded"`, or `"mockup kit already loaded"` if the
kit is already on the page. A reload removes the kit; inject it again and
call `define()` again, and the notes and the variant last shown come back
from localStorage.

## Define a mockup

```js
mockupKit.define("sidebar-actions", {
  target: ".side-panel .note-actions",
  note: "Fewer note actions",
  variants: [
    { id: "A", label: "Two icons, + menu", html: '<button class="icon-btn" aria-label="New note">…</button>' },
    { id: "B", label: "Reordered", apply: (el) => el.append(...[...el.children].reverse()) }
  ]
});
mockupKit.show("sidebar-actions", "A");
```

- `target` is a selector or an element.
- A variant's `html` replaces the inner HTML of a copy of the target;
  `apply(copy)` changes the copy. The original is hidden with
  `display: none` and comes back unchanged, with its listeners, on
  `original(name)` or `clear()`. The copy has no listeners.
- Several mockups can be defined at once. Calling `define()` again with
  the same name replaces that mockup.

Other calls: `show(name, id)`, `original(name)`, `clear()` (restores every
mockup, removes the kit and the stored notes; `clear({ keepNotes: true })`
keeps the notes), `open()` (expands the panel).

## Read the notes

The owner presses Done, which sets `mockupKit.done = true`. Poll it:

```js
mockupKit.done
```

Then read the notes, either as JSON or as text:

```js
mockupKit.notes()          // JSON string
mockupKit.notesMarkdown()  // numbered list, also what "Copy all" copies
```

Each note has `kind` (`point` or `circle`), `mockup` and `variant` (the
mockup it is in, or null for the rest of the page), `variantLabel`,
`shown` (the variant of every mockup at that moment), `comment`, `at`, and:

- point: `selector` (unique in the page), `within` (the path inside the
  mockup's copy), `element` (`tag`, `text`), `control` (the button, link or
  row around it, or null), `viewport` and `page` boxes. An icon in a button
  with no text counts as the button.
- circle: `viewport` and `page` boxes of the drawn loop, `elements` under
  it (`selector`, `tag`, `text`), and `path`, the loop's points relative to
  the box.

Call `clear()` once the notes are read.

## Panel

- Original, A, B…: switch the variant. With focus in the panel, `1`–`9`
  show a variant and `0` the original.
- Point: hover outlines an element; a click selects it and opens a comment
  box. Circle: drag a loop around an area. Esc cancels either. While a mode
  is on, clicks do not reach the app, and the wheel scrolls the box under
  the pointer.
- Notes are numbered markers on the page, shown only while their variant is
  shown. The list has Edit and Delete. Ctrl+Enter saves a comment.
- Drag the header to move the panel; the button beside it collapses it.

## Check it

```
node script/mockup-kit/test.mjs          # demo.html only
node script/mockup-kit/test.mjs --app    # also the served app
```

`--app` needs the server binary in `CARGO_TARGET_DIR` (or `target`), a built
`dist`, and the `aquamarine-pg` container. Screenshots go to
`~/.cache/aquamarine-shots/mockup-kit` (`MOCKUP_KIT_SHOTS` to change).

## Limits

- The app's own listeners on `window` or `document` in the capture phase
  still see pointer and key events from the kit, with the kit's host
  element as the target. Bubbling listeners do not.
- The app's Content-Security-Policy allows no inline scripts, so a
  `javascript:` bookmarklet will most likely not run there. Use
  javascript_tool or the devtools console.
- Elements in the browser's top layer (modal dialogs, popovers) draw above
  the kit.
- If the app re-renders the target's parent while a variant is shown, the
  copy may end up out of place; show the variant again.
