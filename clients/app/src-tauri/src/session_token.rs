// The bearer token of the signed-in session, kept with the device key (see
// keys/store.rs) instead of in the webview's localStorage. Signing out
// stores an empty token, which reads as none.
//
// The commands run off the main thread (`async`): reading the keychain can
// wait on an unlock prompt.
use tauri::AppHandle;
use zeroize::Zeroizing;

use crate::keys::store;
use crate::keys::Error;

const NAME: &str = "session_token";

#[tauri::command(async)]
pub fn session_token_get(app: AppHandle) -> Result<Option<String>, Error> {
    let Some(bytes) = store::read(&app, NAME)? else { return Ok(None) };
    if bytes.is_empty() {
        return Ok(None);
    }
    String::from_utf8(bytes.to_vec()).map(Some).map_err(|_| Error::other("the stored session token is not text"))
}

#[tauri::command(async)]
pub fn session_token_set(app: AppHandle, token: Option<String>) -> Result<(), Error> {
    let token = Zeroizing::new(token.unwrap_or_default());
    store::write(&app, NAME, token.as_bytes())
}
