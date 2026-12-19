# Studio agents

## Summary

Two standing agents in `community/agents/studio/` work on the Studio extension's library: a palette for each new reference image, and new images offered to the moodboards that share their tag. Each one is a workflow whose tool step is a rule pass (`ai/workspace/studio_agents.rs`). They need no model, so they run with AI off and send nothing to a provider. A pass records each change with the workspace's own tools, so the changes wait in Needs you as one set per run, each with Undo. The passes are offered only to workflow tool steps; the in-app AI and MCP clients never see them.

| Agent | Starts | Tier | Needs AI |
|---|---|---|---|
| Image palettes | Every hour | Ask | No |
| Moodboard offers | Every hour | Ask | No |

The plan's row for these agents (G39) names no tier, so each starts on Ask. The Agents screen changes the tier.

A change an agent proposed before is never proposed again, whatever became of it, so a dismissed palette, tag or card stays dismissed. The passes compare against the agent's earlier changes (`ai_actions`) and keep no state of their own.

Both passes read the references added to the library in the last 14 days, at most 50, newest first, that show a file (`data.file`, the name of the workspace file the app keeps for the image).

## Image palettes

`image_palettes` finds the file a reference names among the workspace's plain attachments, by name, ignoring case. It skips:

- **sealed references:** counted in the reply ("N encrypted images skipped.");
- **sealed files:** a sealed attachment's name is sealed too, so a name the server can't find, in a workspace that holds sealed attachments, is counted the same way. Their bytes are never read;
- **large files:** over 20 MB, or over 40 megapixels once the header is read. Neither is decoded;
- **unreadable files:** anything but PNG, JPEG or WebP, or a file that fails to decode.

The image is shrunk to fit 64 by 64 pixels and its main colours are counted:

1. Opaque pixels go into bins of 16 levels a channel; transparent ones are left out.
2. The fullest bins are taken in turn, each as the mean of its pixels. A bin within ΔE 12 (CIE76, in CIELAB under D65) of a colour already taken adds its pixels to that colour.
3. At most 5 colours are kept, each covering 3% of the opaque pixels or more, the largest first.

Then the saved palettes the server can read are compared with those colours. For each of the image's colours, the pass takes the ΔE to the palette's nearest colour, and averages these by how much of the image each colour covers. **A palette is close when that average is 15 or less.** Extra palette colours don't count against it. The closest palette wins; on a tie, the newest.

- **A close palette:** the pass proposes `studio_references_update` with the image's tags plus the palette's name ("Tag Harbour wall with the Harbour palette"). The `tags` argument replaces a record's tags, so the proposal carries the tags the image had when it was read. An image already tagged with that palette's name gets nothing.
- **No close palette:** the pass proposes `studio_palettes_add` with the reference's title as the name (cut to 80 characters) and one `colors` line per colour, `#rrggbb name`, such as `#1d3557 Dark blue`. The name is plain: Black, White, a shade of grey, or a hue (red, orange, yellow, brown, green, teal, blue, purple, pink), with "Dark" or "Light" for deep or pale shades.

A reference the agent proposed a tag for is not read again. A palette proposal is matched by its hex codes, so an image whose colours were offered as a palette before, whether it waits, was saved or was dismissed, gets neither a second palette nor a tag for the saved one.

## Moodboard offers

`moodboard_offers` reads Studio's moodboards (`boards`) that have a library tag and a canvas (`note_id`). Tags are compared as the workspace stores them: lower case, spaces as hyphens. For each new reference with a board's tag, it proposes `notes_add_card` with the canvas's id and the reference's `file` ("Add Harbour wall to the Coast moodboard"). Accepted, it puts a 320 by 320 file card on the canvas where it covers no other card.

A board gets nothing when:

- its canvas already shows that file;
- its canvas is archived or missing;
- its canvas is sealed: counted in the reply ("N encrypted moodboards skipped.");
- its tag is blank. Studio puts the newest images on such a board itself when it's made.

## `notes_add_card` file cards

This work added a third kind of card to `notes_add_card`: `file`, the name of a workspace file, beside `text` and `note_id`. It takes one of the three. The file must be one of the workspace's plain attachments, found by name ignoring case; any other name is refused with "file names no file in this workspace". The card keeps the attachment's stored name. A sealed canvas is refused as for the other cards.

## Design choice: rule passes, not instructions

1. **Instructions with a vision model:** the model could name colours better and judge which board suits an image. Each run spends tokens, needs AI on, and sends the image to a provider.
2. **Rule passes (picked):** colours are counted from the pixels, and boards are matched by tag. They run with AI off, every hour, at no cost. Colour names are plain ("Dark blue"), and an image is offered only to boards whose tag it already has.

Option 2 follows the plan's "cheap first" rule. Together the passes chain: a tag from a saved palette can match a board's tag, and the next run offers the image to that board.

## Kept tests

- `cargo test -p aquamarine-server --lib studio_agents`: tables for colour counting, palette distance and colour names, colours read from a PNG, and every Studio pack running a Studio pass.
- Contract case `audience-agents/studio-image-palettes`: a palette tag for an image close to a saved palette, kept with the image's other tags once accepted; a new palette for an image no palette matches; a sealed reference counted; no repeats, and a dismissal that sticks.
- Contract case `audience-agents/studio-moodboard-offers`: offers on the boards with the image's tag only, none where the canvas shows the file, a sealed canvas counted, the accepted card on the canvas, a missing file refused, and a dismissal that sticks.
- Contract case `audience-agents/ai-off-passes-call-no-model`: with AI off and a provider selected, each Studio pass proposes a change and sends nothing to the provider.
