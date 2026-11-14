#[cfg(not(target_arch = "wasm32"))]
fn main() -> Result<(), slint::PlatformError> {
    use aquamarine_app::{App, Config};
    // set_xdg_app_id needs a platform and must run before the first window.
    // The id must match the installed aquamarine.desktop so docks show its
    // name and icon.
    slint::BackendSelector::new().select()?;
    slint::set_xdg_app_id("aquamarine")?;
    let _app = App::new(Config::system())?;
    slint::run_event_loop()
}

// The web build starts from crates/aquamarine-web.
#[cfg(target_arch = "wasm32")]
fn main() {}
