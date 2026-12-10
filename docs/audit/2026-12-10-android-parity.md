# Android app parity with the desktop app

Branch `feat/android-app`. The Android app is the same Solid client as the
desktop app (`clients/app`) in the Tauri 2 Android shell, so every screen ships
in both. This list tracks the places where the two differ.

Status:

- **done**: works on Android the same way as on the desktop, or has a mobile
  equivalent.
- **gap**: missing or wrong on Android, and fixable on this branch.
- **blocked**: needs a decision from the owner.
- **desktop-only**: has no meaning on a phone; the reason is given.

Evidence:

- **built**: the code path is in a debug APK that compiled. Nobody has run it
  on a device.
- **code**: read in the source only.
- **shot**: a phone-width screenshot of the web build.

No row is device-verified: the owner tests builds on a phone.

## Screens

All screens come from `src/screens/routes.ts` and use the same components on
both platforms. Below 768px they follow the 2026-12-05 mobile picks.

| Screen | Status | Evidence | Files |
|---|---|---|---|
| Today (timeline, Now row, tray) | done | built | `screens/today.tsx`, `today_timeline.tsx`, `today_tray.tsx` |
| Lists and task views | done | built | `screens/views.tsx`, `tasks.tsx`, `task_editor.tsx` |
| Calendar | done | built | `screens/calendar.tsx`, `week_card.tsx` |
| Routines and routine runs | done | built | `screens/routines.tsx` |
| Notes, page tree and page editor | done | built | `screens/pages.tsx`, `page_tree.tsx`, `page_editors.tsx` |
| Search and command palette | done | built | `screens/search.tsx`, `palette.tsx` |
| Tag pages | done | built | `screens/tag.tsx` |
| Focus | done | built | `screens/focus.tsx` |
| Notifications | done | built | `screens/notifications.tsx` |
| Onboarding and sign-in (email code, GitHub device or browser flow) | done | code | `screens/onboarding.tsx`, `store.ts` `setServer`/`githubWebStart` |
| Extension views (People, Personal, Recipes) | done | built | `extensions/view.ts`; frames load from `about:srcdoc`, which `src-tauri/src/lib.rs` `app_origin` allows |
| Publish | done | built | `screens/publish.tsx` |
| Local graph widget, widgets and panes | done | built | `screens/link_graph_widget.tsx`, `widgets.tsx`, `workspace.tsx` |
| AI bar, inline suggestions, autoplan | done | built | `screens/ai_bar.tsx`, `ai_inline.tsx`, `note_suggestions.tsx`, `autoplan.tsx` |
| Settings (all sections in `screens/settings/`) | done, except the rows below | built | `screens/settings.tsx` |

## Mobile layout picks (2026-12-05)

| Pick | Status | Evidence | Files |
|---|---|---|---|
| Bottom navigation bar | done | built | `screens/bottom_nav.tsx` |
| Capture button (replaces Ctrl+N) | done | built | `screens/shell.tsx` `.capture-fab` |
| Settings as a section list, sheets, keyboard toolbar, drawer Edit, today circle | done | built | on main before this branch |
| Night polish (touch targets, 360px calendar title, contrast) | done | built | `feat/mobile-night-polish`, merged in 5a486e7c |

## Platform features

| Feature | Status | Evidence | Files |
|---|---|---|---|
| Device key, account keys and session token | done | built | `src-tauri/src/keys/android_keystore.rs`, `KeyFiles.kt` (Keystore-sealed files) |
| Links open in the system browser | done | built | `platform.ts` `openExternal`, opener plugin |
| AI provider calls from the app | done | built | `device_workflows.ts` `providerUsable`, http plugin |
| Saving when the app is left | done | code | `save_on_close.ts` saves on `visibilitychange`; Android has no close request |
| Android Back gesture | done | built | `src/android.ts`, `MainActivity.kt` |
| System bar colours follow the theme | done | built | `src/android.ts` |
| App data left out of backups | done | built | `gen/android/.../data_extraction_rules.xml` |
| Keyboard shortcuts (Mod+N, Mod+T, digits) | done | code | mobile equivalent: bottom nav, capture button, More menu; `platform.ts` `desktopKeys` |
| Export to a file | done | code | `platform.ts` `saveFile` passes the MIME type to Android's save dialog. A cancel returns null (dialog plugin `mobile.rs`), and the fs plugin writes the returned `content://` URI through the content resolver |
| Import, theme file and extension image pickers | done | code | `<input type="file">`; wry 0.57 handles `onShowFileChooser` |
| About: platform in the diagnostics report | done | code | `settings/about.tsx` `reportFor` reports "Android (Tauri)" |
| About: update notice | done | code | `settings/about.tsx` names the Android app |
| Recovering the account key with the recovery code | done | built | The desktop asks in a separate window so the main webview never holds the code. Android asks in a native dialog with a hidden, screenshot-blocked field: `RecoveryCode.kt`, `src-tauri/src/keys/android_recovery.rs`, `keys/mod.rs` `ask_recovery_code` |
| Holding the whole account key (set up the key, approve devices, rekey collections, workflow keys, runners) | done | code | `account_keys.ts` `desktopBackend` answers `desktop: true` in every Tauri build, so `settings/account_key.tsx`, `devices.tsx`, `runners.tsx` and `collection_keys.ts` treat the phone as a full-key device |
| Showing a new recovery code | done | code | `keys/mod.rs` `keys_commit` shows it in the dialog plugin's message dialog (`tell`), which Android draws as a readable alert |
| Approving devices, verifying members, replacing the account key | done | code | `keys/mod.rs` `ask` uses the dialog plugin's message dialog, which Android shows with the same button labels |
| Workspace folder (Markdown mirror) | done | built | Picked with the system folder picker (Storage Access Framework), so other apps can read it: `platform.ts` `androidFs`, `src-tauri/src/android_folder.rs`, `WorkspaceFolder.kt`, `capabilities/android-folder.json`. Differences from the desktop: the folder is optional, and setup's Skip and the Settings row say that notes are then kept only on the server (`onboarding.tsx` `WorkspaceFolder`, `settings.tsx` `Workspace`, `vault.ts` `skip`); changes other apps make are picked up when Aquamarine comes back to the front, not while it runs in the background; a rename deletes the old file first, as the system has no atomic replace, so after a crash between the two the next scan puts the copy back (`vault.ts` `notes`); moving a workspace to another folder keeps access to the old one |
| Extensions loaded from the workspace folder | done | code | `extensions/host.ts` reads local extensions through the same folder access |
| Passkey settings | done | code | `settings/passkeys.tsx` hides passkeys in every Tauri build, desktop included |
| Tray, close to tray, Quit hold | desktop-only | code | `src-tauri/src/tray.rs`; Android manages app lifetime itself |
| Start on login | desktop-only | code | `settings.tsx` `StartOnLogin` hides when the autostart plugin is missing; Android has no login items |
| One copy at a time | desktop-only | code | `lib.rs` `take_instance_lock`; Android runs one copy |
| Workflow runs while the app is closed | desktop-only | code | `device_workflows.ts` reports `background: false`; Android stops background apps, so the server fallback runs them (commit 23f10795) |

## Owner decisions (2026-12-10)

1. The workspace folder uses the system folder picker, not a folder inside
   the app.
2. `feat/mobile-night-polish` is merged into `feat/android-app`.
3. The folder is optional on phones; skipping it says plainly that the notes
   are kept only on the Aquamarine server.
