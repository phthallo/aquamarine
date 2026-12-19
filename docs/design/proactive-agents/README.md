# Proactive agents mockups

Reference screens for `PLAN-agents.md` (G9–G39, WPs 7.1–7.8). Static HTML plus a PNG of each. Sizes: 1280 × 800; `g-tile` 427 × 800 (a 1/3 tile); `g-phone` 390 × 844. Default light theme; build from `styles/application.css` tokens. Agent hue is `--hue-violet`, workflows `--hue-teal`; the warning underline uses the theme's warning token.

Treat these as the starting point: what each screen contains and in what order.

| File | Items | What's on screen, top to bottom |
| --- | --- | --- |
| `g-note-marks` | G9, G10, G16, G18, G19, G23, G28 | Note tree with a violet dot by notes with unseen changes. Breadcrumb row with the changes button (history icon + 5). Body text plain at rest. Right margin: one mark per changed block, filled violet dot for changes, hollow ring (warning or accent) for suggestions. The first block is hovered: light tint, dotted underlines on the two links the gardener added. Question answered as a one-line draft (first line, Keep, Discard). Mark popover in the margin: writer, time, what, Undo, "1 of 5" › |
| `g-agents` | G12, G13, G15 | Agents title, Interruptions a day stepper, Pause all switch. Table grouped by kind (Notes, Tasks, Research): name, what it watches · where it runs, tier segmented control (Off, Suggest, Ask, Auto), this week, cost. A low-kept agent shows "38% kept" and "Lower to Suggest". Detail sheet: runs, model, reads web, workflow and memory links, recent receipts with Undo, Show more |
| `g-needs-you` | G14, G17, G22, G35 | Today › Needs you tab. Groups by agent with its dot: Stuck detector card (task, "moved 4 times · due", Split, Give to agent, Drop, Keep); Merge finder change set with a checkbox per step, Accept N, Dismiss, Why?; "Reviewer held back 3 · Show"; People pages line with Add and ✕; "+2 more". Right panel stays Today's note, with the Close-out mark |
| `g-welcome-back` | G4, G25, G26, G28, G30, G33 | Today › Timeline. "Since 22:40 · 9 h" card, collapsible: one line per agent with a writer dot and one action (Open, Undo, Activity); sealed work waiting shown in grey; "Needs you 4 · Open". Timeline with a "Best hours" band and the next item carrying Related links |
| `g-tile` | G9, G10 | The note in a 1/3 tile: no marks, plain text. Changes button pressed; bottom sheet "5 changes", Undo all, one row per change (mark, writer + what, where, ›) |
| `g-phone` | G9, G10 | The note on the phone at rest: plain text, the changes button top right, the one-line draft |

Under heavy use the Volume rules in the main plan apply. No explainer text anywhere: marks, counts and receipts are the explanation. Nothing shows inline in a note at rest.
