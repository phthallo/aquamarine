# Orchestrator state

## ALERT
(none)

## Open PRs
- #658 fix(ai): search chip (branch claude/search-chip-r1). Head 5502c9eeb0eaa0964e3317f001f877faadbf223e, reviewed in full, local checks pass. Merge when checks pass.
- #659 feat: capture batch (branch claude/capture-batch-r1). Head 089757fc846814b720b0ec6c6aa6ac57336616cc, reviewed in full, local checks pass (contract suite left to CI). Merge when checks pass.

## In flight (Claude cloud builds; review when their -report branch lands)
- own-links (board 482; brief on claude/plan-own-links; base bde35ba8b, so rebase first).

## Held
- plan-or-task (496; claude/plan-or-task, 73bf0ffef): the build left it out of the batch. Kind, day and time of the six plans stay, but 73bf0ffef moves the second sentence from the title to the notes. Owner to say: (1) does "reads exactly as on main" include the title? (2) if so, should 543fbe748 (a deadline is a task) go in alone? It leaves all six as they were.

## Done
- finished-entry-title: #657, 2d3f0ac1bdd96f20ffb9cee74501ccb75f5b82ed. CI and Image on main passed.

## To look at live (Captain, in Dogfood)
- #656 feat(about) 8b97d87: connections by web address, file and workflow; Close level with the sheet title; Working now Try again at narrow widths; past-failures row.
- #657 2d3f0ac: Today, Recently finished: a day's journal row has its latest entry as the title, also after a reply.

## Log
- 2027-01-02T12:55Z Captain: set up the night shift.
- 2027-01-02T13:30Z night: merged #657; opened #658 (search-chip) and #659 (capture-batch).
