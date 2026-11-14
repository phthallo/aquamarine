//! `Aquamarine.host` and `Aquamarine.origin` (lib/aquamarine.rb), from
//! `AQUAMARINE_SCHEME`, `AQUAMARINE_HOST` and `AQUAMARINE_PORT` with Rails'
//! development defaults (http, localhost, 3000). An empty port leaves it
//! out, as production's unset port does.
use crate::params;

pub fn host() -> String {
    std::env::var("AQUAMARINE_HOST").unwrap_or_else(|_| "localhost".into())
}

pub fn origin() -> String {
    let scheme = std::env::var("AQUAMARINE_SCHEME").unwrap_or_else(|_| "http".into());
    let host = host();
    let port = std::env::var("AQUAMARINE_PORT").unwrap_or_else(|_| "3000".into());
    let default_port = (scheme == "https" && port == "443") || (scheme == "http" && port == "80");
    if params::blank(&port) || default_port {
        format!("{scheme}://{host}")
    } else {
        format!("{scheme}://{host}:{port}")
    }
}
