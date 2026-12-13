// Asks for the recovery code in RecoveryCode.kt's native dialog in
// gen/android. The command thread waits until the dialog closes.
use jni::objects::JString;
use zeroize::Zeroizing;

use super::android_keystore::{call, Failure};

// The code typed, or None when the dialog was cancelled.
pub(crate) fn ask() -> Result<Option<Zeroizing<String>>, String> {
    call("app.aquamarine.mobile.RecoveryCode", |env, class| {
        let code = env.call_static_method(class, "ask", "()Ljava/lang/String;", &[])?.l()?;
        if code.is_null() {
            return Ok(None);
        }
        let code = JString::from(code);
        let text = Zeroizing::new(String::from(env.get_string(&code)?));
        Ok(Some(text))
    })
    .map_err(|failure| match failure {
        Failure::Lost(text) | Failure::Other(text) => text,
    })
}
