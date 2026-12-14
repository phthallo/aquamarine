# Performance history

One row per measurement, newest last. Each row comes from:

```sh
script/drive-server                      # in one terminal
cd clients/app
node script/drive.mjs seed --long
node script/drive.mjs perf               # prints the row
```

`perf` builds the client for production, serves it locally and times it in
headless Chromium against the `seed --long` workspace: a note of 150
sections and a list of 300 tasks. Each number is the median of three fresh
browser profiles.

- **Load Today:** from navigation until Today shows its first task.
- **JS heap:** used heap 5 s after Today loads.
- **Open long note:** from navigation until the editor holds all 150 sections.
- **Key to frame:** from a keydown in the long note until the frame after it
  is drawn, over 30 keys typed at the top of the note.
- **Open Lists:** from navigation until the first task row shows.

Compare rows taken on the same machine. Load on the machine moves the
numbers by about 20%.

| Date | Commit | Load Today (ms) | JS heap (MiB) | Open long note (ms) | Key to frame p50 / p95 (ms) | Open Lists (ms) |
|---|---|---|---|---|---|---|
| 2026-12-14 | 06fbd478 | 290 | 10.7 | 1636 | 1096.4 / 1140.8 | 72 |
| 2026-12-14 | 02e413e5 | 266 | 12.8 | 414 | 78.7 / 109.5 | 73 |
| 2026-12-14 | 4a10f1b6 | 273 | 12.8 | 359 | 41.4 / 50.2 | 71 |
