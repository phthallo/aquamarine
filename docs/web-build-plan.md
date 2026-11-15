# Web build plan

Plan for the Phase 4 step "Web build served by the backend at
`/:account/app`" in `docs/rust-slint-rewrite.md`. Research only: nothing
here was built. File and line references are to `feat/rust-slint` at
`63bbf5c` and to the Slint 1.18.1 sources in the cargo registry
(`~/.cache/aquamarine-cargo/registry/src/index.crates.io-*/`). The wasm
spike (`docs/rewrite/spikes/web.md`) is the baseline for anything measured.

## Decisions after W2 (owner, 2026-11-14)

- Renderer: the software renderer (softbuffer into a 2D canvas) is the only
  web renderer. FemtoVG is not built for the web. It drew its first frame
  167 ms later than software and saved no size.
- Size target: at most 3.25 MiB brotli for the first screen. That is the
  fat LTO build's 3.18 MiB rounded up to the next 0.25 MiB
  (`docs/rewrite/performance-baseline.md`, "Web build: owner decisions and
  size levers"). It replaces the 1.5 MiB brotli and 2 MiB gzip target.
- `[profile.web]` uses fat LTO: it peaks at 6.4 GB, the same as without
  LTO, and saves 261 KiB brotli.

## 1. What does not compile or run on wasm32-unknown-unknown

`aquamarine-core` already builds for wasm32 (rewrite doc, Phase 2) and needs
nothing: it has no `std::fs`, threads or clock (`store/platform.rs:60-64`
takes the time from the client), and `getrandom 0.2` gets the `js` feature
on wasm (`crates/aquamarine-core/Cargo.toml:26-29`). Everything below is in
`aquamarine-app` and `aquamarine-kit`.

`std::thread::spawn`, `std::fs`, `std::process` and `SystemTime::now`
compile on wasm32-unknown-unknown but fail at run time (thread spawn and
`SystemTime::now` panic, fs and process return `Unsupported`). So the
compile errors are few and most of the work is replacing code that would
compile and then break.

### Dependencies (`crates/aquamarine-app/Cargo.toml`)

| Line | Dependency | On wasm | Web replacement |
|---|---|---|---|
| 12 | `slint` with `backend-winit`, `renderer-software`, `software-renderer-systemfonts` | Compiles. Software renderer draws through softbuffer into a 2D canvas, CPU raster on the main thread. No system fonts on the web. | `backend-winit` + `renderer-software`, without system fonts (decided after W2, see the top). |
| 16 | `ureq 3` (default `rustls` + `ring`) | `ring` needs clang with a wasm32 C target; `std::net` sockets fail at run time. | `fetch` through `web-sys` + `wasm-bindgen-futures`. |
| 19 | `chrono` `clock` | `Utc::now()` calls `SystemTime::now()` and panics (chrono `src/offset/utc.rs:95-99`); `Local` is fixed at UTC (`src/offset/local/mod.rs:33-57`). | Add chrono feature `wasmbind` on wasm: `Utc::now` reads `js_sys::Date`, `Local` uses the browser's offset. No code change. |
| 21 | `keyring 3` | Compiles: every native store is behind a target cfg, so only the mock in-memory store is left. Silent data loss on reload. | Not built on wasm. IndexedDB + WebCrypto (below). |
| 26 | `rfd 0.18` `xdg-portal` | Compiles with its wasm backend, but `pick_folder` and `FileHandle::path()` do not exist there (rfd `src/file_dialog.rs:325-339`, `src/file_handle/web.rs:34`). | Files picked as bytes; export as a download; no folder picking. |
| 28 | `zip 9.5` `deflate-flate2-zlib-rs` | Compiles (pure Rust; its `getrandom` dep is non-wasm only, zip `Cargo.toml:286`). | Keep; read from `Cursor<Vec<u8>>`. |
| — | `rquickjs` | Not a dependency yet (extension sandbox step is open). `rquickjs-sys` compiles QuickJS C, which needs a libc for wasm32-unknown-unknown that the target lacks. | Feature off on web for now. Later: run extensions in a browser Worker (as `clients/app/src/extensions/sandbox.ts` does) behind the same runtime trait. The sandbox step must put rquickjs under `cfg(not(target_arch = "wasm32"))`. |
| — | mold | `~/.cache/aquamarine-cargo/config.toml` scopes `-fuse-ld=mold` to `x86_64-unknown-linux-gnu`, fine. But `rcheck.sh` exports `RUSTFLAGS="-C link-arg=-fuse-ld=mold"`, which with `--target wasm32-unknown-unknown` goes to `rust-lld` and fails the link. | Web build sets `CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUSTFLAGS` instead of `RUSTFLAGS` (or unsets `RUSTFLAGS`). |
| — | `getrandom 0.3/0.4` | Would fail on wasm without `--cfg getrandom_backend="wasm_js"`. Today only `ahash` (winit Wayland, not wasm), `uuid` (server), `zip` (non-wasm) pull them. | Nothing now. If a new dep pulls one onto the wasm graph, add the cfg flag to the web RUSTFLAGS. |
| 31-33 | `slint-build`, `i-slint-compiler` | Host-side, unaffected. Rust output embeds all resources by default (i-slint-compiler `lib.rs:241-247`), so images work on the web. | — |

Kit (`crates/aquamarine-kit/Cargo.toml`): `slint`, `parley`, `image`
(png, jpeg), `unicode-*`, `comrak` and `i-slint-core` (`image-decoders`,
`svg`, `shared-parley`) are pure Rust and build for wasm.

### Code paths

| Where | What | Web replacement |
|---|---|---|
| `src/api.rs:79-159` | `Http`: ureq, one `std::thread::spawn` per request (`:110`). | `FetchBackend` implementing `Backend` (`api.rs:16-18`): `fetch` with `AbortController` at the same 20 s timeout (`:85`), same headers (`:129-138`). Same origin, so no CORS. |
| `src/keychain.rs:66-160` | `SystemKeychain`: keyring, `std::thread::spawn` + `mpsc::recv_timeout` (`:89-104`), `thread::sleep` retries (`:77-87`). | Not built on wasm. `MemoryKeychain` (`:163-185`) is the web `Keychain`, seeded with the session from the page's boot JSON. The server issues the token on every load, so it need not persist. |
| `src/keys.rs:117-147` | `off_thread` for `Secrets::read`/`write` (device key, identity pins; core `account_key/mod.rs:48-52`, `flows.rs:31-81`). | Web `Secrets`: a non-extractable AES-GCM `CryptoKey` kept in IndexedDB wraps each secret; the wrapped bytes sit in IndexedDB too. `Secrets` is already async, so this fits without core changes. Same trade-off as desktop: plaintext exists in wasm memory while in use. |
| `src/storage.rs:16-59` | `Files`: one JSON file per key with `std::fs`. | `WebFiles`: all keys loaded from one IndexedDB object store before `App::new`, served from a `HashMap`; `set`/`remove` update the map and queue the IndexedDB write in order. Not `localStorage`: its 5 MB quota is too small for one workspace's store value (`store/platform.rs:8-16` keeps a workspace as one value). |
| `src/storage.rs:73-97` | Writer thread for session changes to the keychain. | On wasm call the (in-memory) keychain directly. |
| `src/gate.rs:154-164` | Session read from the keychain on a thread. | Direct call on wasm. |
| `src/gate.rs:519-535` | `device_timezone`: `TZ` env and `/etc/localtime`. | `Intl.DateTimeFormat().resolvedOptions().timeZone` through `js_sys::Intl`. |
| `src/gate.rs:331-357`, `screens/settings/connections.rs:99`, `screens/settings/ai.rs:562` | `browser.open` after an `await`. In a browser this loses user activation, so `window.open` is popup-blocked. | `WebBrowser`: `location.assign(url)` for OAuth (returns to `/:account/app`); `window.open` only for plain links. On the web the gate's GitHub sign-in is not reached (the page is already signed in). |
| `src/browser.rs:12-27` | `xdg-open`/`open`/`cmd` via `std::process`. | As above. |
| `src/picker.rs:22-51` | rfd paths. | Change `Picker::files` to return name + bytes; `folder` not offered on web; replace `save` with `save_bytes(title, name, bytes)` (desktop: dialog + write; web: `Blob` + `<a download>`). |
| `src/screens/settings/data.rs:106-111` | `std::fs::write` of the export. | `save_bytes`. |
| `src/screens/settings/data.rs:119-124, 269-279, 298-330` | Import reads paths with `std::fs::File` on a thread; zip export on a thread (`:254`). | Read from the picked bytes; on wasm run the closure inline (no threads; see below). |
| `src/workspace_folder.rs` (`:115`, `:243`, `:256-330`) | Workspace folder over `std::fs`. | Off on web (rewrite doc, Web app). `WorkspaceFolder` becomes a no-op; `FolderState` hides the row (`screens/settings/folder.rs:24-71`). |
| `src/onboarding.rs:152-156` | A workspace without a folder starts on the Folder step. | On web go straight to `OnboardingStep::Workday`. |
| `src/screens/settings/folder.rs:49` | Opens `file://` path. | Desktop only. |
| `src/lib.rs:55-63` | `SystemClock` via `SystemTime::now`. | `js_sys::Date::now()`. |
| `src/lib.rs:65-101` | `Config::system`, `data_dir` from env. | `Config::web(boot)` with the web backends; `system` and `data_dir` desktop only. |
| `src/main.rs` | `run_event_loop` with the app on the stack. | Web entry in a separate crate (below). On wasm, winit's `run_app` throws to leave the start function, so the `App` must be leaked (`Box::leak`) or kept in a `thread_local`. |
| kit `src/shortcuts/chord.rs:21-29` | `Os::current()` by `cfg!`; on wasm always `Linux`, so Mac users get Ctrl shortcuts. Called from `editor/note.rs:186` and `editor/view.rs:94`. | `Os::set_current(os)` (a `OnceLock` override) that the web entry calls after reading `navigator.userAgentData.platform` / `navigator.platform`. Keeps web-sys out of the kit. |
| kit `src/theme/fonts.rs:10-28`, `editor/note.rs:153` | Fonts picked from the fontique collection. On wasm it holds only the Inter that Slint embeds (i-slint-common `sharedfontique.rs:31-39`): no serif, no monospace, no Inter Italic, no emoji, no CJK. | Fetch font files from the server and register them in `slint::fontique_011::shared_collection()`: monospace and Inter Italic at start (first screen needs them for notes), CJK and emoji on first use (spike: CJK fetched and registered works). |
| kit `src/theme/mod.rs:46-47` | `theme::load(path)` with `std::fs`. | Compiles, unused by the app; leave. |
| Slint `winitwindowadapter.rs:822-830` | Slint looks for `<canvas id="canvas">`. | `index.html` has that canvas. |
| Spike finding | Slint 1.18 overrides the canvas CSS size. | Web entry sizes the window to the viewport at start and on `resize`. |
| Spike finding | Routes need URLs and the back button. | Sync `route::Route::path`/`parse` (`src/route.rs:49,95`) with `history.pushState` and `popstate`. |

### Threads

There are six `std::thread::spawn` sites in the app: `api.rs:110`,
`keychain.rs:96`, `keys.rs:121`, `storage.rs:80`, `gate.rs:156`,
`screens/settings/data.rs:274`. wasm threads need `atomics` +
`build-std` (nightly) + `SharedArrayBuffer` with COOP/COEP headers, which
would also block the cross-origin fonts and images the app shows. Not worth
it. Instead:

- Add `crate::platform::off_thread(f)`: desktop spawns a thread as today,
  wasm runs `f` inline and returns a ready future. Use it at `keys.rs:119`
  (desktop only after the Secrets split), `data.rs:270` and `gate.rs:156`.
- `api.rs` and `keychain.rs` threads are replaced by async fetch and the
  in-memory keychain.
- The zip export and import run inline on the main thread on web. A large
  zip will freeze the canvas for its duration. If that is too slow, move
  it to a Worker later.

## 2. Cargo and cfg layout

Rule: the desktop build sees the same dependency graph and features as
today. Resolver 2 does not unify features of target-specific dependencies
for targets that are not being built, so per-target `[target.*]` sections
do this.

`crates/aquamarine-app/Cargo.toml`:

```toml
[dependencies]
# shared: core, kit, serde, serde_json, futures-channel, zeroize, zip
slint = { version = "=1.18.1", default-features = false, features = ["compat-1-2", "std", "unstable-fontique-011", "backend-winit"] }
chrono = { version = "0.4.45", default-features = false, features = ["clock", "std"] }

[target.'cfg(not(target_arch = "wasm32"))'.dependencies]
slint = { version = "=1.18.1", default-features = false, features = ["renderer-software", "software-renderer-systemfonts"] }
ureq = "3"
keyring = { version = "3", features = [...] }
rfd = { version = "0.18", default-features = false, features = ["xdg-portal"] }

[target.'cfg(target_arch = "wasm32")'.dependencies]
slint = { version = "=1.18.1", default-features = false, features = ["renderer-software"] }
chrono = { version = "0.4.45", default-features = false, features = ["wasmbind"] }
wasm-bindgen = "=0.2.130"        # must equal the wasm-bindgen CLI
wasm-bindgen-futures = "0.4.80"
js-sys = "0.3.107"
web-sys = { version = "0.3.107", features = [
  "Window", "Document", "Element", "HtmlCanvasElement", "HtmlAnchorElement",
  "Location", "History", "PopStateEvent", "Navigator",
  "Request", "RequestInit", "RequestMode", "Response", "Headers",
  "AbortController", "AbortSignal",
  "Crypto", "SubtleCrypto", "CryptoKey", "AesGcmParams",
  "IdbFactory", "IdbDatabase", "IdbObjectStore", "IdbOpenDbRequest",
  "IdbRequest", "IdbTransaction", "IdbTransactionMode",
  "Blob", "BlobPropertyBag", "Url", "File", "FileList", "HtmlInputElement",
] }
rfd = { version = "0.18", default-features = false }   # pick_files only
```

Code:

- `src/platform/mod.rs` with `#[cfg(not(target_arch = "wasm32"))] mod desktop;`
  and `#[cfg(target_arch = "wasm32")] mod web;`. Move `SystemKeychain`,
  `Http`, `SystemBrowser`, `SystemPicker`, `Files`, `DiskFolder`,
  `SystemClock::now_ms`, `device_timezone` and `off_thread` behind it. The
  traits (`Backend`, `Keychain`, `Browser`, `Picker`, `Storage`) stay where
  they are, so screens do not change.
- `Config::system()` desktop only; `Config::web(boot)` web only.
- No Cargo feature flag for "web": `target_arch` is the switch. A feature
  would be unified into desktop builds by `cargo check --workspace`.
- New crate `crates/aquamarine-web` (`crate-type = ["cdylib"]`), depending
  on `aquamarine-app`. Its `lib.rs` is `#![cfg(target_arch = "wasm32")]`
  with all deps under `[target.'cfg(target_arch = "wasm32")'.dependencies]`,
  so the workspace host build compiles an empty crate. It holds the
  `#[wasm_bindgen(start)]` entry, boot JSON read, viewport sizing, history
  sync, font loading and `Os::set_current`. Adding `cdylib` to
  `aquamarine-app` itself instead would make every desktop build link a
  cdylib too.
- Build profile in the root `Cargo.toml`, used only by the web build, so
  `release` stays as is:

  ```toml
  [profile.web]
  inherits = "release"
  opt-level = "z"
  lto = false          # start here; see section 3
  codegen-units = 16
  debug = 0
  ```

  wasm32-unknown-unknown already aborts on panic.
- `build.rs` needs no change: `PROFILE` is `release` for a profile that
  inherits `release`, so Slint debug info stays off (`build.rs:28-35`).

## 3. Size and build memory

### Expected download

- Spike floor (Slint runtime, FemtoVG, embedded Inter, four components):
  3.0 MiB raw wasm, 990 KiB brotli after `wasm-opt -Oz`.
- The app's generated Slint code is about 50 MB of Rust (`app.rs`, from
  the live-preview spike); the debug desktop binary has 138 MB of `.text`
  (`size -A` on the newest worktree build). The release `editor-latency`
  gallery example, kit plus editor only, is 16.9 MB native.
- Estimate for the whole app, `opt-level = "z"` + `wasm-opt -Oz`: 8-15 MiB
  raw wasm, 2.5-4.5 MiB brotli, plus fonts fetched at start (monospace and
  Inter Italic, about 150-250 KiB brotli as Latin subsets).
- So the adopted target (at most 1.5 MiB brotli for the first screen,
  `performance-baseline.md:309`) will very likely be missed by 2-3x. wasm
  cannot load Slint components lazily, so the app cannot be split into
  chunks. Unit W2 measures the real number; the owner then either raises
  the target or accepts the gap. Size levers, in order of effect:
  1. `wasm-opt -Oz` (spike: 1191 to 990 KiB brotli, -17%).
  2. `opt-level = "z"` vs `"s"`: measure both; `z` sometimes loses on
     generated code.
  3. LTO. Measured: thin -70 KiB brotli, fat -261 KiB, both at 6.4 GB.
  4. Fewer `if`/`for` sub-components in the UI. The live-preview spike found
     185 empty-root generated components (8.6 MB of Rust). This is the UI
     refactor already judged not worth it during the rewrite.
  5. Dropping the embedded Inter (-205 KiB brotli) needs a patched
     `i-slint-common` (`sharedfontique.rs:31-33` includes it unconditionally).

### Build memory and time

- Debug `cargo check` of the app peaks at 6-10 GB in one rustc (memory notes,
  2026-11-13). An optimized build adds MIR inlining and LLVM optimization
  of the same crate. It is the largest unknown in this plan.
- Settings that keep the peak down:
  - `CARGO_BUILD_JOBS=1` for the web build, so rustc gets one jobserver
    token and optimizes one codegen unit at a time.
  - `codegen-units = 16` (more, smaller LLVM modules). Do not use 1.
  - LTO: expected not to fit, but fat LTO peaked at 6.4 GB, the same as
    without LTO, and is now used.
  - `opt-level = "z"`/`"s"` inline less than `3`, which also lowers memory.
  - `CARGO_INCREMENTAL=0`, `debug = 0`.
- Separate target dir (`~/.cache/aquamarine-targets/web`). With `--target`,
  `RUSTFLAGS` stops applying to host build scripts, so host artifacts get new
  fingerprints anyway; a separate dir keeps the desktop dirs clean.
- `wasm-opt -Oz` on a 10-20 MB module takes a few minutes and 2-4 GB. Run
  it inside the same rcheck scope.
- If the optimized build does not fit in the 10 GB cap: build the app crate
  at `opt-level = 1` via `[profile.web.package.aquamarine-app]` and rely on
  `wasm-opt -Oz`, at a size cost. Measure before choosing.

### Slint knobs that matter

- `with_debug_info(false)` outside debug builds: already done (`build.rs:28-35`).
- `SLINT_INLINING`: default is off for Rust output (i-slint-compiler
  `lib.rs:250-258`); leave it.
- `SLINT_EMBED_RESOURCES`: default embeds everything for Rust output;
  needed on web, leave it.
- `SLINT_STYLE`: no Qt, so `fluent` on both targets; set it explicitly in
  `build.rs` only if the targets ever differ.
- Renderer: software (softbuffer 2D canvas), decided after W2. It matches
  the desktop renders and drops glow/femtovg from the wasm, but it
  rasterizes on the main thread: a full repaint takes about 110 ms on a 2x
  or 1440p screen.
- Tools: wasm-bindgen CLI `0.2.130` (must equal the crate in `Cargo.lock`),
  binaryen `wasm-opt` 133. No wasm-pack; it adds nothing over the two CLIs
  and wants its own wasm-bindgen download.

## 4. Serving at `/:account/app` and authentication

Today Rails serves the Solid build (`app/controllers/app_controller.rb`):
the page needs a browser session (signed cookie `session_token`,
`app/controllers/concerns/authentication.rb:36-46`), the account must be
one of the user's (`application_controller.rb:17-22`), and the controller
finds or creates a device session named "Web app" and puts
`{server, token, account}` into the page (`app_controller.rb:32-35`). The
app then calls `/api/v1` with `Authorization: Bearer`. Keep that model:
the Slint client already speaks Bearer to `/api/v1`, and Bearer requests
need no CSRF protection.

Page (`clients/web/index.html`, built into `clients/web/dist/`):

- `<canvas id="canvas">` filling the viewport,
  `<meta name="viewport" content="width=device-width, interactive-widget=resizes-content">`.
- `<script type="application/json" id="boot">{"server":…,"token":…,"account":…}</script>`
  injected by the server. JSON in a non-executing script element needs no
  CSP nonce, and the wasm reads it with `getElementById`.
- `<script type="module">import init from "/app-assets/<hash>/aquamarine_web.js"; init();</script>`.

Assets: `/app-assets/<content hash>/aquamarine_web_bg.wasm`, the JS glue
and fonts, with `.br` and `.gz` next to each file.
`Cache-Control: public, max-age=31536000, immutable`; the HTML itself is
`no-store` (it carries the token). The wasm must be served as
`application/wasm` or `instantiateStreaming` fails.

CSP changes from today's (`app_controller.rb:14-26`):

- `script-src 'self' 'wasm-unsafe-eval'`. Without `'wasm-unsafe-eval'`,
  Chrome and Firefox refuse to compile wasm under a CSP. Today's policy
  lacks it.
- `connect-src 'self'` (fonts and API are same-origin; keep `https:` only
  while the extension index needs it).
- `font-src 'self'`, `img-src 'self' data: blob: https:`,
  `worker-src blob:` once extensions run in a Worker.

Routes: `/:account/app` and `/:account/app/*path`, both serving the same
page, so deep links and reloads after `pushState` work.

### Phase 4: Rails serves it

The backend in Phase 4 is still Rails. `AppController#show` switches
`INDEX` to `clients/web/dist/index.html` and swaps the localStorage
bootstrap for the boot JSON element. `config/routes.rb:51-55` gains
`get "app/*path", to: "app#show"`. `public/app-assets` is a symlink to the
dist assets. Check during the unit that `ActionDispatch::Static` sends the
`.br` file and that Rack's MIME table maps `.wasm` (add it in an
initializer if not). Sign-out on web goes to the server's browser sign-out,
not only `DELETE /api/v1/session`, or the cookie keeps the page signed in.

### Phase 5: the Rust server serves it

`aquamarine-server` reads only Bearer today (`src/auth.rs:1-4`) and has no
static files or cookies. The route depends on the Phase 5 step that ports
the sign-in pages, since that step decides the browser session cookie.
Since the cutover is single, the Rust server signs its own cookie (opaque
session token, `HttpOnly; Secure; SameSite=Lax`) and does not need to
verify Rails' `MessageVerifier` format.

- `GET /{account_id}/app` and `GET /{account_id}/app/{*rest}`:
  cookie → `sessions` row → identity → membership in `account_id`.
  No cookie: redirect to the sign-in page with the return path. Not a
  member: redirect to `/accounts`. Else find or create the device session
  "Web app" (same query as `Current.identity.sessions.devices.find_or_create_by!`),
  render the page with the boot JSON, `Cache-Control: no-store`, the CSP
  above.
- `/app-assets/*` via `tower_http::services::ServeDir` with
  `precompressed_br()` and `precompressed_gzip()`, plus a `SetResponseHeader`
  layer for `Cache-Control: immutable`. Needs `tower-http` features `fs` and
  `set-header` (today only `trace`, `crates/aquamarine-server/Cargo.toml`).
- The bundle directory is a config value (`AQUAMARINE_WEB_DIST`), so the
  server binary does not embed 3-5 MiB of assets and the client can be
  rebuilt without rebuilding the server.
- Contract tests: unauthenticated GET redirects; another account's id
  redirects; a member gets 200 with a "Web app" device token in the boot
  JSON and no token in any URL; `.wasm` has `Content-Type: application/wasm`
  and `Content-Encoding: br` when asked.

## 5. Implementation units

"Slint lane" = needs a compile of `aquamarine-app` (any target), which goes
through `rcheck.sh` one at a time. "Light lane" = Rails or
`aquamarine-server` only. Each unit is one commit on `feat/rust-slint`.

| # | Unit | Lane | Time |
|---|---|---|---|
| W0 | Tools and build script. Get wasm-bindgen CLI 0.2.130 and binaryen 133 from their GitHub releases into `~/.cache/aquamarine-web-tools`, checked against published SHA-256 (needs owner OK for the download). Confirm `rustup` installs `wasm32-unknown-unknown` from `rust-toolchain.toml`. Write `script/web-build.sh`: `cargo build --profile web --target wasm32-unknown-unknown -p aquamarine-web`, then `wasm-bindgen --target web`, `wasm-opt -Oz --strip-debug --strip-producers`, content-hash the files, write `.br`/`.gz`, print raw/gzip/brotli sizes. Add an rcheck variant that sets `CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUSTFLAGS` instead of `RUSTFLAGS`, `CARGO_BUILD_JOBS=1`, target dir `aquamarine-targets/web`. No build yet. | none | 45 min |
| W1 | Compile split. Cargo target sections (section 2); `src/platform/{desktop,web}.rs`; move the desktop impls behind cfg; web stubs that return "not available on the web" errors; `off_thread` helper at `keys.rs:119`, `data.rs:270`, `gate.rs:156`; direct call at `storage.rs:80`; chrono `wasmbind`; `Os::set_current` in the kit. Gate: `cargo check -p aquamarine-app --lib --target wasm32-unknown-unknown` and desktop `cargo check -p aquamarine-app --tests` both pass, desktop `Cargo.lock` diff only adds wasm deps. | Slint (2 checks) | 90 min |
| W2 | First wasm build and measurement. `crates/aquamarine-web` (start fn, boot JSON read, leaked `App`, viewport sizing from the spike) and `clients/web/index.html`. Run `script/web-build.sh` once with FemtoVG and once with the software renderer. Record peak RSS (`/usr/bin/time -v`), wall time, raw/gzip/brotli size, and first frame in headless Firefox against a static file server with a fake boot JSON (gate shows its server error, which is enough for a first frame). Write the numbers into `docs/rewrite/performance-baseline.md`. **Decision point for the owner:** size target and renderer. | Slint (release wasm build x2) | 90 min |
| W3 | Network, time and device facts. `FetchBackend` with 20 s abort; `SystemClock` via `Date.now`; `device_timezone` via `Intl`; Mac detection into `Os::set_current`; `Config::web(boot)` seeding `MemoryKeychain` with the session and `Files` with the server. Unit tests for request mapping run on desktop by keeping the `Request` → fetch-init mapping a pure function. | Slint (wasm check) | 60 min |
| W4 | Storage and secrets. `WebFiles` (IndexedDB preload, ordered write-behind, error to the same `keychain_error` toast path as desktop, `lib.rs:195-204`); web `Secrets` with a non-extractable AES-GCM wrap key in IndexedDB. Reload keeps the device key; clearing site data shows the "lost device key" state the core already handles (`keys.rs:84`). | Slint (wasm check) | 90 min |
| W5 | Shell behaviour on web. History sync with `Route::path`/`parse` and `popstate`, stable ids in URLs; workspace folder off (`WorkspaceFolder` no-op, Settings row hidden, `onboarding.rs:152` skips the Folder step); `WebBrowser` (`location.assign` for OAuth, `window.open` for plain links); sign-out navigates to the server sign-out. | Slint (wasm check) | 75 min |
| W6 | Files on web. `Picker::files` returns name + bytes on both targets (desktop reads the path in `off_thread` as today); `save_bytes` replaces `save` + `std::fs::write` (`data.rs:106-111`); import reads zips from `Cursor<Vec<u8>>` (`data.rs:298-330`). Desktop behaviour unchanged; its existing import/export tests keep passing. | Slint (desktop tests for data.rs + wasm check) | 75 min |
| W7 | Fonts on web. Ship Latin subsets of a monospace face and Inter Italic as hashed assets, loaded before the first frame and registered in `shared_collection()`; CJK and emoji fetched when text in that script first appears (kit `theme/fonts.rs`, `editor/note.rs:153`). Count the start fonts in the size report. | Slint (wasm build) | 75 min |
| W8 | Rails serves the Slint bundle: `AppController` new index + boot JSON, CSP with `'wasm-unsafe-eval'`, `app/*path` route, `.wasm` MIME and `.br` check, controller test updates. Then a full manual pass in headless Firefox: sign in through the Rails page, open `/:account/app`, reach Today, reload a deep link. | Light (Rails) + one browser run | 60 min |
| W9 | CI: wasm build job, size report, fail over the target chosen in W2. **Done.** Result: the Web build job in `.github/workflows/ci.yml` runs `script/web-build.sh`, writes first-screen raw/gzip/brotli to the job summary and fails over 3.25 MiB brotli; CI has not run it yet. | CI only | 45 min |
| W10 | Rust server route (Phase 5, after the sign-in pages step): `/{account_id}/app[/*rest]`, cookie session, membership check, "Web app" device token, `ServeDir` with precompressed files, contract tests from section 4. **Done.** Result: `/{account_id}/app[/*rest]` and `/app-assets/*` match Rails after W8, with the `return_to`, bearer-first and web OAuth return changes; `site/web-app`, `site/web-app-assets` and `signin/return-to-the-web-app` pass on both servers. | Light (server) | 90 min |
| W11 | Owner's phone test from the spike (`docs/rewrite/spikes/web.md`, "Phone test"), including Gboard Backspace (`deleteContentBackward`). If it still fails, a small upstream-style patch to Slint's `wasm_input_helper.rs`, kept in the repo (no upstream posting). | Owner, then Slint | — |

Order: W0 → W1 → W2 (decision) → W3, W4, W5, W6, W7 in any order, one
Slint check each → W8 → W9. W10 follows the Phase 5 sign-in step. The Solid
build can be removed after W8 plus W11.

Extensions on web stay off until the sandbox step defines its runtime
trait; that step adds a Worker implementation for wasm.

## Open items

- [ ] First screen over the size target (3328 KiB brotli). `rfd` is no
      longer a wasm dependency; it was unused there. Release build of
      `feat/rust-slint` at `5defdb3` plus that change and the flash toasts:
      3364.1 KiB brotli, 36.1 KiB over (wasm 3297.0, JS glue 10.7,
      Geist Mono 32.8, Inter Italic 23.6). W8's 3342.4 KiB was measured
      before the extension views and other app commits landed, so the two
      builds do not show what dropping `rfd` saved; with LTO an unused
      crate is probably removed anyway. In the 14155.5 KiB wasm after
      `wasm-opt`, the code section is 11698.9 KiB in 52403 functions (the
      56 bodies over 10 KiB add up to 1116.5 KiB, the largest 62.1 KiB) and
      the data section 2289.0 KiB, which includes the embedded Inter and
      the app's embedded images. Next levers: lever 4 above (fewer `if`/`for`
      sub-components) for code, lever 5 (no embedded Inter, -205 KiB) for
      data.
- [x] Flash messages in the web app. OAuth and MCP callbacks redirect to
      `/:account/app` or one of its settings pages with a flash ("Slack
      connected.", "Slack declined the connection.", errors). Both servers
      put it in the boot JSON as `"flash":[{"kind":…,"message":…}]`, with
      `kind` `notice` or `alert`, and leave the key out when there is none;
      loading the page uses it up (`site/web-app` checks this). Done:
      `aquamarine-app/src/boot.rs` reads `flash`, skipping unknown kinds and
      entries it cannot read; the shell shows each message once in its
      toast when it first opens, one after another, an `alert` as an error.

## Riskiest unknown

Whether an optimized `wasm32` build of `aquamarine-app` fits in rcheck's
10 GB cap in reasonable time. Debug checks already use 6-10 GB, and an
optimized build of the same 50 MB of generated Rust has never been run.
W2 answers it before any web feature work. The size target (1.5 MiB
brotli) is the second risk and is probably missed by 2-3x.
