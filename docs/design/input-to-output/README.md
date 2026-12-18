# Input to output mockups

Reference screens for plan section U (WPs 3.5, 3.6, 4.7). Each `.html` is static and opens in a browser; each `.png` is the same screen. Sizes: 1280 × 800, phone 390 × 844. Colours are the default light theme; build from `styles/application.css` tokens, not these hex values.

Treat these as the starting point: they show what the screens must contain and the order things appear in. Layout details may change to fit the tile rules in U.

| File | Items | What's on screen, top to bottom |
| --- | --- | --- |
| `u1-u3-composer` | U1–U3 | Today tabs (Timeline, Needs you + count), timeline. Composer: the typed text, send button, reading chips as a radio group (Task · Fri 15:00, Event · Fri 3–4pm, Journal, Ask AI), and a preview line naming what will be made and where it shows ("Adds a task: Venue walkthrough" / "Fri 19 Dec, 15:00 · 30 min · #hackathon · shows on Today") |
| `u4-land-and-peek` | U4 | Day view with the new item outlined and a "Just added" badge. Side sheet: "Saved to Friday · Undo", the record's fields (When, Length with "learned from similar tasks", Project, Tags, From linking back to the journal line), Open task and Close. Below the day: a change-set card quoting the request, then Added / Added / Linked lines, View all 3 and Undo all |
| `u6-activity` | U6 | Filter chips by writer (Everyone, You, AI, Workflows, Agents, MCP clients, Extensions). Receipt rows: time, writer dot and name, verb + linked record, a source line, Undo (or "Delete to undo"). Side panel: the selected receipt with Who, When, Read, Sent out, a diff, Open note and Undo |
| `u7-needs-you` | U7 | Today with the Needs you tab selected. Queue in the main column: a change set with a checkbox per change, Accept N, Dismiss, Why?; an agent question with answer buttons; people and sweep suggestions with one action and ✕. Key hints A D E J K. The right panel stays Today's note |
| `u5-u8-live-work` | U5, U8 | Today tabs, Working now: a run row with writer, job, "step 3 of 6 · 2 min", Stop, a progress bar and numbered steps with the current one bold; a scheduled run with where it runs. The timeline item being worked on carries a "Claude is on it" badge. Side sheet: the draft with a "Draft · being written" pill, text streaming in, Keep and Discard |
| `u10-phone` | U10 | A system notification with Open and Undo. Today tabs, the running work row, the timeline. Composer above the bottom nav with reading chips. Bottom nav: Today (with the Needs-you count), Calendar, Notes, Activity |

These show a light day. Under heavy use the Volume rules in plan section U apply: grouped rows with counts, "+N more", load more on scroll, "99+" counts, merged notices.

Rules the screens follow: no helper or explanatory text; only user content scrolls; Needs you is a tab on Today, never a replacement for the timeline.
