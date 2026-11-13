//! Opening web addresses in the system browser, for sign-in with GitHub and
//! for connecting an integration, whose OAuth pages run there.

/// Where the app opens a web address.
pub trait Browser {
    fn open(&self, url: &str) -> Result<(), String>;
}

/// The system's default browser.
pub struct SystemBrowser;

impl Browser for SystemBrowser {
    fn open(&self, url: &str) -> Result<(), String> {
        let command = if cfg!(target_os = "macos") {
            std::process::Command::new("open").arg(url).spawn()
        } else if cfg!(windows) {
            std::process::Command::new("cmd")
                .args(["/C", "start", "", url])
                .spawn()
        } else {
            std::process::Command::new("xdg-open").arg(url).spawn()
        };
        command
            .map(drop)
            .map_err(|e| format!("Could not open the browser: {e}"))
    }
}
