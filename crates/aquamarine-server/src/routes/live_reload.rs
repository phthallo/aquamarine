//! Debug builds only: site pages reload themselves when a file under
//! assets/ or src/routes/home/ changes, or when the server restarts.
//! Release builds serve nothing here.

#[cfg(not(debug_assertions))]
pub fn router() -> axum::Router<crate::AppState> {
    axum::Router::new()
}

/// The tag that loads the reload script, for the end of a site page's
/// `<head>`.
#[cfg(not(debug_assertions))]
pub(super) fn script_tag(_nonce: &str) -> String {
    String::new()
}

#[cfg(debug_assertions)]
pub use dev::{router, script_tag};

#[cfg(debug_assertions)]
mod dev {
    use std::convert::Infallible;
    use std::path::Path;
    use std::sync::LazyLock;
    use std::time::{Duration, SystemTime};

    use axum::Router;
    use axum::http::header;
    use axum::response::sse::{Event, KeepAlive, Sse};
    use axum::response::{IntoResponse, Response};
    use axum::routing::get;
    use futures_util::Stream;
    use futures_util::stream::unfold;
    use tokio::signal::unix::{SignalKind, signal};

    use crate::AppState;

    const WATCHED: [&str; 2] = ["assets", "src/routes/home"];

    /// Tells the page this process apart from the one before a restart.
    static BOOT: LazyLock<String> = LazyLock::new(|| {
        SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
            .to_string()
    });

    const SCRIPT: &str = r#"let boot;
const events = new EventSource("/__dev/reload");
events.addEventListener("boot", (e) => {
  if (boot && boot !== e.data) location.reload();
  boot = e.data;
});
events.addEventListener("change", () => location.reload());
"#;

    pub fn router() -> Router<AppState> {
        LazyLock::force(&BOOT);
        Router::new()
            .route("/__dev/reload", get(events))
            .route("/__dev/reload.js", get(script))
    }

    async fn script() -> Response {
        (
            [
                (header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            SCRIPT,
        )
            .into_response()
    }

    pub fn script_tag(nonce: &str) -> String {
        format!(r#"<script src="/__dev/reload.js" defer nonce="{nonce}"></script>"#)
    }

    /// The newest modification time and the file count under the watched
    /// folders; a deleted file changes the count.
    fn snapshot() -> (Option<SystemTime>, usize) {
        fn walk(dir: &Path, state: &mut (Option<SystemTime>, usize)) {
            let Ok(entries) = std::fs::read_dir(dir) else {
                return;
            };
            for entry in entries.flatten() {
                let Ok(meta) = entry.metadata() else { continue };
                if meta.is_dir() {
                    walk(&entry.path(), state);
                } else {
                    state.1 += 1;
                    state.0 = state.0.max(meta.modified().ok());
                }
            }
        }
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut state = (None, 0);
        for dir in WATCHED {
            walk(&root.join(dir), &mut state);
        }
        state
    }

    enum Step {
        Boot,
        Watch((Option<SystemTime>, usize)),
    }

    async fn events() -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
        let stream = unfold(Step::Boot, |step| async move {
            let last = match step {
                Step::Boot => {
                    let event = Event::default()
                        .event("boot")
                        .data(BOOT.as_str())
                        .retry(Duration::from_millis(500));
                    return Some((Ok(event), Step::Watch(snapshot())));
                }
                Step::Watch(last) => last,
            };
            // An open stream would hold the graceful shutdown forever, so it
            // ends on the same signals.
            let mut terminate = signal(SignalKind::terminate()).ok()?;
            loop {
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_millis(250)) => {}
                    _ = tokio::signal::ctrl_c() => return None,
                    _ = terminate.recv() => return None,
                }
                let now = snapshot();
                if now != last {
                    // EventSource drops events with no data.
                    let event = Event::default().event("change").data("change");
                    return Some((Ok(event), Step::Watch(now)));
                }
            }
        });
        Sse::new(stream).keep_alive(KeepAlive::default())
    }
}
