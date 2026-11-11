# Account keys, verified identities, the Rust key core and extension frames

Branch `feat/account-keys`, on top of `feat/key-wrapped-tokens` (see `key-wrapped-tokens.md`). Commits: `f1fe1f0` (account keys and verified identities, server and app), `fc97f3d` (device key in the OS keychain or a non-extractable CryptoKey), `2ac31f4` (ACL for key commands), `5dacfcc` (extension views and widgets in sandboxed iframes), `05d2f86` (forget opened collection keys when the server holds another device key). Review fixes on `fix/account-keys-review`: `0471d8b`, `9ae5a9a` (reset, rotation and re-key handling), `5bcb7ec` (extension frames), `2e846e8` (re-wrap shared keys for other members' tokens).

## Overview

Before this branch, each collection key was wrapped to every device (and key token) separately, and the webview held or used the device key. This branch changes four things:

1. A per-person account key sits above the devices. Collection keys are wrapped to it, so a new device needs one approval instead of one wrapped copy per collection.
2. Account keys are signed, rotations are chained, devices get certificates, grants are signed and members verify each other. The server can no longer add a key of its own without a device noticing.
3. On desktop, every private key is handled in Rust. The webview sends server data in and receives results.
4. Extension views and widgets no longer render in the main webview. They render in sandboxed iframes that can only talk to the app through a validated message protocol.

Product decision: the web build can read and write encrypted collections but cannot set up keys, approve devices, re-key or share. Only the desktop app can.

The server is still not trusted with plaintext, but it still sees a key token's secret on each request that uses one. That hole is unchanged from `key-wrapped-tokens.md`.

## 1. Account key

The server calls it the identity key (`app/models/identity_key.rb`). One version holds three P-256 pairs:

- an encryption pair, which collection keys are wrapped to
- a signing pair (ECDSA), which signs devices, rotations, grants and other people's keys
- a recovery pair, derived from a recovery code

How it works:

- **First key.** A desktop makes the three pairs and a recovery code (32 characters from a 32-letter alphabet, 160 bits; the alphabet has no O, so a typed O is read as 0). The server stores the public keys, a self-signature, a `recovery_check` (an HMAC made with the recovery code) and two kinds of wrapped private halves: one to the creating device, one to the recovery public key.
- **New device.** A device registers its public key and shows a pairing code. An already approved desktop shows the same code in a native dialog and, on confirmation, wraps the account key to the new device and signs a certificate for it. A desktop is approved as `full` (gets the signing half and can approve others). A browser is approved as `decrypt` only (gets the encryption half).
- **Collection keys.** Wrapped to the account key's encryption public key, with a signature by the granter's account key.
- **Rotation.** A new version is signed by the previous version's signing key. It is made when a device is revoked. Only devices the old key certified get the new one. The desktop re-wraps the collection keys it can open and that this person's account key signed, and re-signs the member verifications it holds. The server keeps keys of disabled extensions, because their current key version is read from them. The old collection keys are deleted only after the check that the new key holds every key that is still current. The old key's signatures on other people are deleted only for those the device signed again. The device then re-keys each encrypted collection through the existing re-key endpoint.
- **Reset.** A key made from scratch (first key, or after every device is gone) must carry a `recovery_check` and has no rotation signature. Devices do not follow a new root; they ask the person to approve it again. `DELETE /identity_key` is refused with 422 when this session has no full device grant and another session does. That session must reset, or be signed out first.
- **Recovery.** `keys_recover` takes no code. It opens a separate `recovery` window and waits for the code from it (see part 3). It checks the code against the root key's `recovery_check`, checks that the current key follows from that root by signatures, opens the recovery copy, and wraps the key to the current device.
- **Members.** A member's collection keys are wrapped to that member's account key, using keys this device has verified (part 2).
- **Re-key.** The new key is wrapped for this person's account key, for every current member's account key that held the old version, and for every member's key token that held the old version, except revoked tokens. `GET /collection_keys` lists other members' tokens as `member_tokens`: only `public_key`, `certificate`, `signer_id` and `collection_keys` (held versions), with no id. It is empty unless the session holds the full account key, and each token lists only the collection key versions that this session also holds. A re-key grant names another member's token with `token_public_key`, and the server finds the token among the previous holders. A `session_id` in a grant must be one of the signed-in person's own sessions. A grant names a holder by one of the two, never both. The server refuses a re-key that leaves out a person or token that held the old version. A member's token gets the new key only if it held the old one.
- **Token certificates.** A desktop that makes a key token signs `key-token|<workspace id>|<public_key>` with its current account key and sends the signature (`certificate`) and the key's id (`signer_id`). The server refuses a new key token whose certificate does not verify with a live key of the same person (`Session#key_token_is_certified`). `keys_rekey` wraps the new key only to tokens whose certificate verifies with a key the device trusts, so a public key the server added is skipped. It returns the skipped public keys as `uncertified_tokens`. Tokens made before certificates stay valid but get no new key on a re-key, and the person is told to make them again in Settings.
- **Re-key after a member leaves.** Removing a member deletes their grants and adds each collection they held a key for to `accounts.collections_to_rekey`. `GET /collection_keys` returns the list as `collections_to_rekey`. When a desktop that holds the full account key loads, it re-keys each listed collection it holds (`rekeyAfterLeave`) and tells the person. A successful re-key removes the collection from the list. A failure is retried on the next load.
- **Legacy grants.** A grant wrapped to a device's own public key with no signature (from before account keys) is read-only. The device opens it but `keys_seal` refuses to encrypt new records with it. The Rust core takes such a grant only while no account key is open. Once a device trusts an account key (the web build: has a pin), it takes no unsigned key wrapped to it. The old migration step (`migrate`) is gone. A collection moves off a legacy key by a re-key.

Main files:

- Server: `app/models/identity_key.rb`, `identity_key_grant.rb`, `identity_key_signature.rb`, `collection_key_grants.rb`, `app/controllers/api/v1/identity_keys_controller.rb`, `collection_keys_controller.rb`
- Client: `clients/app/src/account_keys.ts` (one interface, two backends), `collection_keys.ts`

## 2. Verified identities

- **Self-signature.** Each version signs its own public keys. A version is checked by `IdentityKey#signatures_verify` on the server and again by every device.
- **Rotation chain.** Version n+1 carries a signature by version n over `rotate|<message>`. A device that trusts version n follows the chain forward and stops at any gap, unsigned version or new root.
- **Device certificates.** The account key signs `device|identity|version|session|public key|full-or-decrypt`. The server refuses a device grant without a valid certificate (`IdentityKeyGrant#certificate_verifies`).
- **Grant signatures.** A collection key grant carries the granter's signature over the recipient key, the ephemeral key and the wrapped value. A device opens a grant only when a key it trusts signed it. A signature made by Rust is checked by Ruby against a shared vector (`collection_crypto_vectors.json`, `rust` entry).
- **Token certificates.** The account key signs `key-token|<workspace id>|<public_key>` for each key token. The server refuses a new token without a valid certificate, and a desktop wraps a re-key only to tokens with a certificate from a key it trusts.
- **Member verification.** Two members compare a six-digit safety number computed from both keys. Each then signs the other's key (`IdentityKeySignature`). A device wraps keys only to member keys that one of its own trusted keys signed, and follows that member's rotations.
- **Pinning.** Each device keeps a pin (identity, version, signing public key) of its own person's key. The pin is set when the key is made on the device, approved after the person compares the pairing code, or recovered. Everything else is derived from it.
- **Web app.** It shows a pairing code, and after the person confirms writes the pin and then checks the same chains and signatures with WebCrypto. It trusts only grants its own key signed. It does not verify members.

Main files:

- Server: `app/models/collection_crypto.rb` (message formats), `identity_key_signature.rb`
- Rust: `clients/app/src-tauri/src/keys/trust.rs`, `messages.rs`
- Web: `clients/app/src/account_keys.ts` (`webBackend`, `chain`)

## 3. Trusted Rust core on desktop

All private keys are used in `clients/app/src-tauri/src/keys/`. The webview calls commands such as `keys_load`, `keys_open`, `keys_seal`, `keys_approve`, `keys_rekey`.

What is stored where:

| Secret | Location |
| --- | --- |
| Device key | OS keychain, or a file (mode 0600) in the app data folder when the system has no keychain service at all (`keys/store.rs`, `device_key.rs`). Each call tries the keychain again, and retries up to 3 more times, 300 ms apart, on `PlatformFailure`. One `in-keychain` marker file per install (not one per secret) is set on any successful keychain read or write. The file is used only when the keychain fails, there is no marker and the system has no keychain service. On Linux that means D-Bus shows `org.freedesktop.secrets` is neither running nor startable; if the D-Bus reply does not settle it, the keychain counts as installed. macOS and Windows always count as having one. A keychain that is installed but failing gives a "locked" error for every name, pins included, with or without the marker, and the file is not used. The marker also covers a Secret Service that D-Bus cannot start, such as a password manager that is not running: after the marker is set, that reads as "locked". Before the first secret goes to the file, a native dialog asks the person. Cancelling keeps encryption off on this device, and the answer is remembered in a `file-allowed` file. Once a keychain answers, secrets in the file move into it, and the file is overwritten with zeros and removed. On a copy-on-write or flash disk the old blocks may survive. `store::prime` reads the device key in a background thread at startup, so an install from before the marker gets it on launch. An explicit "no entry" from a working keychain reads as no key unless the file holds one |
| Pin of the trusted account key | Same store |
| Account key private halves | Not stored locally. Wrapped to the device on the server, opened in Rust on each load, kept in memory |
| Collection keys | Memory only. Opened from grants on each load. Sign-out calls `forgetKeys`, which drops every opened key and the loaded state (`keys_forget`). A re-key does not hold its new key; the next load opens it from its grant |
| Recovery code | Shown once in a native dialog after the key is stored. Never stored. When entered for recovery, it is typed in the separate `recovery` window, sent over a channel to Rust and held in `Zeroizing`. The main webview never sees it. The window is incognito with its own data directory (see below) |

Native dialogs (`ask` in `keys/mod.rs`) appear for:

- confirming the pairing code on a new device (`keys_trust_approval`)
- approving a device (`keys_approve`)
- verifying a member (`keys_verify_member`)
- making a new account key after a reset (`keys_create` when keys already exist)
- showing the recovery code (`keys_commit`)
- keeping keys in a file on a system with no keychain, before the first secret is written there (`store::allow_file`)

Settings shows a notice about the missing keychain in every state once keys have loaded, not only after approval.

The client never makes a new device key when the server already has a public key for this session and the device holds none (`collection_keys.ts`). A key store that cannot be reached right now reads as empty, and a new key would sit beside the real one. It shows the lost-key message, which mentions starting or unlocking a keychain app.

Entering the recovery code uses a window of its own, not a dialog (`keys_recover`, `recovery.html`). Closing that window cancels the recovery with a "declined" error. The window is built with `incognito(true)` and its own `data_directory`, so it gets a separate web context and a process that ends when the window closes, and nothing typed is stored. On Linux, wry makes an ephemeral WebKit context for incognito. This was not checked in a running app.

The first account key, rotation and revoke (`keys_rotate`), re-key, sharing with a verified member and making a key token do not ask. Their protection is that the webview must already be the legitimate caller (see holes).

Memory (`src-tauri/src/memory.rs`, called first in `run`):

- On Linux with glibc, `mallopt(M_PERTURB)` overwrites freed heap blocks in the app process. That covers Rust and WebKitGTK's UI-process copies, including the recovery code's IPC payload.
- Release builds also set `PR_SET_DUMPABLE=0`: no core dumps, and other processes of the same user cannot ptrace the app or read its memory. Debug builds skip it so a debugger works.
- Elsewhere, a global allocator wipes Rust's own freed memory. The system webview's buffers on macOS and Windows are not wiped.
- Neither change has been checked in a running app.

Every server value is checked in Rust before use: grants need a trusted signer, devices need a certificate, a newly stored key must equal what the device made (`keys_commit`), and `keys_rekey` and `keys_share` only accept member keys already in the trusted set.

ACL: `src-tauri/build.rs` lists the app's commands, so each needs a permission. `capabilities/keys.json` grants those permissions to the `main` window only, and only when it loads local files (`"local": true`). A frame or another window cannot call them. `capabilities/recovery.json` gives the `recovery` window only `keys_recovery_code` and closing itself, and `keys_recovery_code` also checks the window label.

## 4. Untrusted content out of the main webview

Extension code already ran in a worker sandbox (`sandbox.ts`, `relay.js`). The worker runtime is scoped inside the bootstrap function, so an extension's top-level names cannot collide with it or reach it. This branch moves its output out of the main DOM:

- `frame_host.ts` creates an `<iframe sandbox="allow-scripts allow-forms" srcdoc=...>`. The origin is opaque, so the frame has no access to the app's DOM, storage or Tauri IPC. `allow-forms` is there only so a form's submit event fires.
- The frame has its own CSP: `default-src 'none'; script-src 'unsafe-inline' blob:; form-action 'none'`. No network, no images, no fonts, and a form cannot navigate the frame.
- A load the app did not start by setting `srcdoc` (the iframe moved in the DOM, or the frame navigated itself) resets `srcdoc` to the frame's own document first. The message port is handed over only on a load the app started.
- The host sends the already-cleaned HTML and a style snapshot over a `MessageChannel`. `frame.js` draws charts, pickers and menus and reports clicks, form sends and key presses.
- `connectFrame` checks the shape and size of every message. Strings, lists and form data have length and count caps (form data: 256 KB as JSON; `exclude` lists: 500 items; `keys`: 200 items). Navigating (`go`), opening a note (`note`), opening a link (`url`), running a command, sending an action (`act`) and forwarding a shortcut with Ctrl, Meta or Alt (`keydown`) are honoured only while `navigator.userActivation.isActive`. A webview without that API refuses them. Escape needs no activation.
- The theme arrives as a snapshot: the app stylesheet, the theme sheets and, if the preference `custom_css_in_extensions` is on, the person's custom CSS. The preference defaults to off.
- Keys: a frame can forward a key press only if it has a modifier (while activated) or is Escape. In the frame, the webview's own action for a forwarded Ctrl or Meta combination (print, find, reload) is blocked, except editing keys (copy, paste, select, arrows, delete). The frame's context menu is blocked outside text fields, because its reload and back items would navigate the frame.

Main files: `extensions/frame_host.ts`, `frame.js`, `relay.js`, `view.tsx`, `widget.tsx`, `app/models/account/preferences.rb`.

## Trust boundaries

| Layer | Can do | Cannot do |
| --- | --- | --- |
| Server (honest or not) | Store ciphertext, public keys, wrapped keys, signatures; see key-token secrets per request; withhold or reorder data; refuse service | Read records, add an account key or a holder that a device will trust without a signature from a pinned key, make a device accept a new root without the person approving |
| Server that changes its code | Log key-token secrets and read what those tokens hold; omit devices from lists | Anything else above |
| Browser app | Decrypt and write with keys signed by its own pinned key; show pairing codes | Approve devices, rotate, re-key, share, verify members, recover |
| Desktop main webview | Call the key commands, including `keys_open`, while it runs | Read a private key; approve, verify or reset without the native dialog |
| Extension frame | Draw its HTML; send validated messages; ask for page and tag suggestions | Reach app DOM, storage, IPC or the network; navigate, open links or notes, run commands or forward shortcuts without a user press |
| Rust core | Hold all private keys; refuse untrusted server data | Know that its caller is not compromised |
| OS keychain | Protect the device key at rest | Protect against code running as the same user |

## Known holes

### High

| Hole | Impact | Possible fix |
| --- | --- | --- |
| `keys_open` can be called in a loop by a compromised main webview | Script in the main webview (an XSS, a bad dependency) can ask Rust to decrypt every record of every collection this device holds, and send it out, since the app CSP allows `connect-src http: https:`. The ACL limits callers to the main window, not to legitimate ones. This cannot be closed: a compromised main webview can always send data out through the user's own server, external links and image URLs. A content security policy would only narrow that. | Return plaintext only for records the current view asked for; rate limit and cap `keys_open`; native confirmation for bulk reads; tighter app CSP |
| A removed member keeps the collection keys they already opened, until a desktop re-keys | A member who left can still decrypt anything written under keys they opened, and keep copies of it. The server drops their grants but not their memory. Collections are re-keyed when the next desktop with the full account key loads, so new writes stay readable to the removed member until then. Records written before the re-key stay readable to them. | Cannot be closed for data they already saw; the gap before the re-key could shrink by re-keying at removal time, which needs a desktop online |
| The server sees a key-token secret on each request | A modified server reads everything the token holds. This is inherent to bearer tokens: the server must see the secret to accept it. | Local relay; reproducible builds; short expiry |

### Medium

| Hole | Impact | Possible fix |
| --- | --- | --- |
| A full-key desktop of any member still sees the public keys of other members' tokens | `member_tokens` in `GET /collection_keys` has no ids. It is empty unless the session holds the full account key, and lists only collection key versions that session also holds. The desktop needs the public keys to re-key without a re-grant step. They are not secrets, but they show who holds keys. This cannot be closed without that extra step. | List them only during a re-key |
| An older install whose keychain app is not running on its first launch after the update | The keychain app is one D-Bus cannot start, and there is no `in-keychain` marker yet. The app shows the lost-key message and makes no new key, so this is not a security hole. It is a failure until the person starts or unlocks the keychain app and reopens Aquamarine. | Nothing more needed |
| The recovery code can be read from the system webview's own copies on macOS and Windows, and a fake prompt can phish it | The system webview there frees its copies of the IPC payload without wiping them. A compromised main window can also show the person a fake recovery prompt. Same root as the `keys_open` high hole. | A native input dialog; fix the main webview hole |
| The web app trusts only grants its own key signed | Keys shared by a verified member stay unreadable in a browser until a desktop countersigns them (`status.countersign`). Not a leak, but a missing feature that looks like a failure. | Desktop countersigns on its next load (partly done); show the reason in the web UI |
| Legacy unsigned grants can still be opened | A device with no trusted account key opens unsigned grants wrapped to its own public key. The server can wrap a key of its own to that public key, so these keys are read-only: nothing new is sealed with them (`keys_seal` refuses). Once the device trusts an account key it takes no unsigned grant. | Remove the legacy path after a deadline |
| Web pin lives in `localStorage` | Script from the same origin can overwrite it and make the browser trust a different account key. The desktop keeps the pin in the keychain or file. This cannot be closed: the server serves the web app's JavaScript, so same-origin script can read the pin wherever the page stores it. | Store the pin in IndexedDB with a non-extractable key signature; or require a desktop to confirm browser pins |
| The Tauri ACL has not been checked at runtime | The permission list was built and compiled, but no run confirmed that a non-main window or a frame gets a denial and that the main window still works. A wrong identifier would break the app or leave commands open. This cannot be closed without the app running. | Run the app and call a command from a second window and from a frame |
| User activation in a frame for WebKitGTK | `navigator.userActivation` may not carry from the frame to the parent window on Linux. If not, navigation, links, notes, commands, actions and shortcuts from frames are refused, and a webview without the API refuses them all. This cannot be closed without the app running. | Check on the target platforms; if it fails, relay a trusted pointer event from the frame |

### Low

| Hole | Impact | Possible fix |
| --- | --- | --- |
| A server reset forces every device to pair again | Availability only. Every device sees a new root and asks for approval; without the recovery code, collection keys wrapped to the old key are lost. | Documented; recovery code backup |
| Markdown pages still render in the main window | Page content not made by extensions is not in a frame. It goes through the existing sanitizer. | Render pages in a frame too |
| Keychain holds a different device key than the legacy `localStorage` key | The legacy key cannot be imported. The app reports "this device has nowhere to keep its key" and does not use it. Removed on purpose; rare. | Offer an explicit choice of which key to keep |
| Frame theme ignores the live token preview | A frame shows the saved theme, not the unsaved one while the person edits tokens in settings. | Send a restyle on the preview event |
| The whole app stylesheet (about 150 KB) goes to each frame | Memory and message cost per view and widget; it also gives frame content the app's class names and CSS. | A smaller stylesheet for extension HTML |
| Auto-height not confirmed in a real browser | Passed in jsdom. A headless Chromium render showed themed content, but resizing to fit was not confirmed. | Check in the desktop webview |
| `suggest` exposes page titles and tags to frame content | Limited by the frame CSP (no network). `suggest` itself is not checked for activation. | Return only results for the focused picker; limit rate |

### Tests

A shared `test/setup.ts` clears the jsdom document after each test, so one file's DOM does not leak into the next.

## Verification

Run:

| Check | Result |
| --- | --- |
| Rails integration tests, `test/integration/end_to_end_collections_test.rb` (20 tests) | Cover device registration, certificates, rotation, recovery check, shared workspaces, signed grants, member removal, re-keys with other members' tokens |
| Client vitest, including `account_keys.test.ts` and the host tests for frames | Full client run: 279/279, including a desktop re-key after a member leaves |
| Rust unit tests, `keys/tests.rs` (14 tests) | A Rust-signed grant matches the vector that `collection_crypto_test.rb` verifies; re-keys skip tokens without a trusted certificate; Ruby-made values read in Rust; a Ruby-written record opened through a signed account-key grant, as `keys_open` does; chain following; member trust; signed grants only; device grant opens only for its key; recovery code rebuilds keys; safety number agreement with web; digits match web; keychain fallback with a fake keychain that fails on demand |
| Headless Chromium render of a frame | Themed content shown |
| Desktop `vite build` | Compiles. The Rust build was checked with the ACL commit, not after the frame CSP change |

Not verified:

- The Tauri ACL at runtime, with a second window or a frame
- User activation from a frame to its parent in WebKitGTK
- Frame auto-height in a real browser
- Native dialogs on any OS (not launched)
- That the recovery window gets a separate web context and process, and keeps nothing typed (incognito and `data_directory`, not run)
- A real locked keychain or missing Secret Service, and the D-Bus check itself. The fallback rules in `store.rs` are tested against a fake keychain that fails on demand.
- The file-fallback dialog, on any OS
- `mallopt(M_PERTURB)`, `PR_SET_DUMPABLE=0` and the wiping allocator in a running app
