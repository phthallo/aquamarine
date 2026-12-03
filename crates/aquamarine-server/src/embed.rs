//! Files the site pages serve, by path from the crate root. Release builds
//! compile them in; debug builds read them on each request, so an edit shows
//! on the next reload without a rebuild.
//!
//! Keyed on `debug_assertions` rather than `AQUAMARINE_ENV`: the source tree
//! exists only where the binary was built, and `AQUAMARINE_ENV` defaults to
//! development, so a release image missing the variable would read paths that
//! are not there.

#[cfg(not(debug_assertions))]
macro_rules! embedded_bytes {
    ($path:expr) => {
        ::std::borrow::Cow::<'static, [u8]>::Borrowed(include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/",
            $path
        )))
    };
}

#[cfg(debug_assertions)]
macro_rules! embedded_bytes {
    ($path:expr) => {
        ::std::borrow::Cow::<'static, [u8]>::Owned($crate::embed::read($path))
    };
}

#[cfg(not(debug_assertions))]
macro_rules! embedded_str {
    ($path:expr) => {
        ::std::borrow::Cow::<'static, str>::Borrowed(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/",
            $path
        )))
    };
}

#[cfg(debug_assertions)]
macro_rules! embedded_str {
    ($path:expr) => {
        ::std::borrow::Cow::<'static, str>::Owned(
            String::from_utf8_lossy(&$crate::embed::read($path)).into_owned(),
        )
    };
}

pub(crate) use {embedded_bytes, embedded_str};

/// The file at `path` under the crate root, or nothing (logged) when it
/// cannot be read.
#[cfg(debug_assertions)]
pub(crate) fn read(path: &str) -> Vec<u8> {
    let full = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(path);
    std::fs::read(&full).unwrap_or_else(|error| {
        tracing::error!(path = %full.display(), %error, "cannot read site file");
        Vec::new()
    })
}
