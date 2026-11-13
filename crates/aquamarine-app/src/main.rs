use aquamarine_app::{App, Config};

fn main() -> Result<(), slint::PlatformError> {
    let _app = App::new(Config::system())?;
    slint::run_event_loop()
}
