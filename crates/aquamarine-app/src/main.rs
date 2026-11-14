#[cfg(not(target_arch = "wasm32"))]
fn main() -> Result<(), slint::PlatformError> {
    use aquamarine_app::{App, Config};
    let _app = App::new(Config::system())?;
    slint::run_event_loop()
}

// The web build starts from crates/aquamarine-web.
#[cfg(target_arch = "wasm32")]
fn main() {}
