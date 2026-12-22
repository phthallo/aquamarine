// The sign-in for the Android "Needs you" widget, which asks the server
// itself (NeedsStore.kt). It goes to the activity only while such a widget is
// on the home screen, and only for an https server. Signing out or switching
// workspace erases it there.
import type { Store } from "./store"

export function watchNeeds(store: Store) {
  const needs = window.aquamarineNeeds
  if (!needs) return
  const session = () => (store.signedIn ? store.generation : null)
  // Unset when the app starts signed out, so that the first check erases.
  let current: number | null | undefined = session() ?? undefined
  let offered = false

  const offer = () => {
    const { server, token, accountId: account } = store
    // No token yet while the keychain is locked.
    if (!server || !token || !account) return
    offered = true
    if (server.startsWith("https://") && window.aquamarineAndroid?.needsPlaced?.()) needs.postMessage(JSON.stringify({ server, token, account }))
  }

  const check = () => {
    if (session() !== current) {
      current = session()
      offered = false
      needs.postMessage("{}")
    }
    if (!offered) offer()
  }
  store.subscribe(check)
  check()
  // A widget is added while the app is hidden. Its rows are read again too,
  // when they are over a minute old.
  document.addEventListener("visibilitychange", offer)
}
