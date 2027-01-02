# Orchestrator state

## ALERT
(none)

## Open PRs
(none)

## In flight (Claude cloud builds; review when their -report branch lands)
- own-links (board 482; brief on claude/plan-own-links; base bde35ba8b, so rebase first).

## Held
- plan-or-task (496; claude/plan-or-task, 73bf0ffef): the build left it out of the batch. Kind, day and time of the six plans stay, but 73bf0ffef moves the second sentence from the title to the notes. Owner to say: (1) does "reads exactly as on main" include the title? (2) if so, should 543fbe748 (a deadline is a task) go in alone? It leaves all six as they were.

## Done
- finished-entry-title: #657, 2d3f0ac1bdd96f20ffb9cee74501ccb75f5b82ed. CI and Image on main passed.
- search-chip (390): #658, ed5595955f85f769e6fda534df20f28302876f53. CI and Image on main passed.
- capture-batch (485, 489, 504, 332, 545, 549, 551, 470, 530, 532, 513, 552, 554, 578, 582, 498, 517; holds needs-keys, subtask-writes and undone-lines): #659, c2fb81b8ad8e77705550bbe98fbc4c28200229a2. CI and Image on main passed.

## To look at live (Captain, in Dogfood)
- #656 feat(about) 8b97d87: connections by web address, file and workflow; Close level with the sheet title; Working now Try again at narrow widths; past-failures row.
- #657 2d3f0ac: Today, Recently finished: a day's journal row has its latest entry as the title, also after a reply.
- #658 ed55959: highlight words in the header search with the AI chat open: no Selection chip. Text selected on the page still has one. Not checked in Firefox, Safari or the desktop app.
- #659 c2fb81b: "No exact matches" with close rows on the Search screen and in Alt+K (also phone and offline); undo of a task with an added subtask names it; a moved date on Auto is one row; change times on a calendar in another zone; A/D/J/K in Needs you from the pane's bar; a refused subtask stays as a draft. No screen of it was opened in the build or the review.

## Log
- 2027-01-02T12:55Z Captain: set up the night shift.
- 2027-01-02T13:30Z night: merged #657; opened #658 (search-chip) and #659 (capture-batch).
- 2027-01-02T13:32Z night: merged #658 and #659.
- 2027-01-02T13:45Z night: CI and Image passed on main for #658 and #659. own-links has no report yet.
- 2027-01-02T14:15Z night: nothing to do. No new report; own-links has a build (84d3825be, 12:58Z) but still no report branch.
