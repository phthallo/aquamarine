# Client rewrite

Decided 2026-11-03. Rails stays as the JSON API and the job, mail and
integration host. The client is rewritten in SolidJS and TypeScript in
`clients/app`, one build for the Tauri desktop app and the web app at
`/:account/app`. The Rails HTML screens, Hotwire and everything only they
used are deleted once the client covers them.

Each step leaves the app working and is one commit on `rewrite/client`.
Tick a step when it is merged.

## Phase 1: Solid client at parity with today's client

- [x] Toolchain: solid-js, vite-plugin-solid, TypeScript, vitest with
      Solid testing. Old `.js` files keep working beside `.tsx` until
      each is ported; `src/solid.tsx` mounts a component under the old
      screen contract. Inbox is the first `.tsx` screen.
- [x] Store in TypeScript with an outbox: every write applies to the
      local snapshot at once and queues; the queue flushes in order when
      the server answers, and a flush failure keeps the entry. Conflict
      rule: the server's newer record wins; a note that lost is kept as a
      "Conflict copy" page.
- [x] Solid UI (Kobalte + Tailwind 4, components copied into
      `src/ui`): its theme variables map onto the existing `--accent`,
      `--radius`, font and density variables in `src/styles/ui.css` so
      theme, accent, font, density and custom CSS keep working. Tailwind
      preflight is left out while the shared stylesheet styles the rest of
      the app. Only the components in use.
- [x] Shell and sign-in screens (setup, sign in, profile, workspaces).
- [x] Today, Inbox, Tasks with the task views and filters moved from
      `app/javascript/views` into the client as TypeScript.
- [x] Task editor and shared fields.
- [x] Pages (reader, editor, outline, links), Routines, Settings.
- [x] Workspace: layout tree, panes, widgets, drag and drop.
- [x] Remove `dom.js` and the last `.js` sources; extension copies
      `preference_fields` from the client instead of `app/javascript`.

## Phase 2: screens that only exist as Rails views

Each needs API endpoints first, then the screen.

- [x] Projects: create, update, archive, restore, reorder.
- [x] Calendar (day and week) and calendar events.
- [x] Focus sessions.
- [x] Notifications.
- [x] Search, Report, Ask.
- [x] Routines: create, update, archive, restore. Pages: archive, restore,
      favorite, duplicate, daily. Tasks: pause, resume, unschedule,
      reorder, autoplan.
- [x] Settings: workday, notifications, passkeys, devices, webhooks,
      members and invitations, export, import, Ask key, tags,
      connections (OAuth starts in the browser and returns to the app).
- [ ] Onboarding and GitHub web sign-in handing a device token to the
      client.

## Phase 3: delete what the client replaced

- [ ] Rails HTML controllers, views (keep mailers, the `/app` route and
      provider callbacks), `app/javascript`, Stimulus, Turbo, importmap,
      Solid Cable, `image_processing`, the Turbo refresh in
      `ChangeBroadcaster`.
- [ ] Rails tests for the deleted screens; keep API, model, mailer and
      integration tests.
- [ ] STATUS.md, README, Dockerfile.
