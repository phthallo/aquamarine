//! `aq` against a running server, with the contract suite's database
//! (`crates/aquamarine-contract`). Skipped unless `CONTRACT_BASE_URL` and
//! `CONTRACT_DATABASE_URL` are set.
use std::path::{Path, PathBuf};
use std::process::Command;

use aquamarine_contract::{Env, Workspace};
use serde_json::{Value, json};

/// The scopes `aq login` asks for (`src/login.rs`).
const SCOPES: &[&str] = &[
    "read:workspace",
    "read:tasks",
    "write:tasks",
    "read:projects",
    "read:notes",
    "write:notes",
    "read:calendar",
    "read:routines",
    "read:focus",
    "write:focus",
];

struct Aq {
    state: PathBuf,
}

impl Aq {
    /// Signed in as `aq login` leaves it, with a token limited to aq's scopes.
    fn signed_in(env: &Env, ws: &Workspace, base: &str, name: &str) -> Aq {
        let dir = std::env::temp_dir().join(format!("aq-test-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let state = dir.join("aq.json");
        let token = env
            .session(ws.identity_id, Some(SCOPES), Some(ws.account_id))
            .unwrap();
        let saved = json!({
            "server": base, "token": token, "account": ws.account(), "account_name": "Kim's workspace"
        });
        std::fs::write(&state, saved.to_string()).unwrap();
        Aq { state }
    }

    /// Exit code, standard output, standard error.
    fn run(&self, args: &[&str]) -> (i32, String, String) {
        let out = Command::new(env!("CARGO_BIN_EXE_aq"))
            .args(args)
            .env("AQ_STATE", &self.state)
            .output()
            .unwrap();
        (
            out.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&out.stdout).trim().to_string(),
            String::from_utf8_lossy(&out.stderr).trim().to_string(),
        )
    }

    fn json(&self, args: &[&str]) -> Value {
        let mut args = args.to_vec();
        args.push("--json");
        let (code, out, err) = self.run(&args);
        assert_eq!(code, 0, "{args:?}: {out} {err}");
        serde_json::from_str(&out).unwrap()
    }
}

impl Drop for Aq {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.state.parent().unwrap_or(Path::new("/nonexistent")));
    }
}

fn setup() -> Option<(Env, String)> {
    let env = Env::from_env().unwrap()?;
    let base = std::env::var("CONTRACT_BASE_URL").unwrap();
    Some((env, base.trim_end_matches('/').to_string()))
}

#[test]
fn add_reads_the_line_leaves_a_receipt_and_undoes() {
    let Some((env, base)) = setup() else { return };
    let ws = env.workspace().unwrap();
    let aq = Aq::signed_in(&env, &ws, &base, "add");

    let (code, out, err) = aq.run(&["add", "call", "mum", "friday", "3pm"]);
    assert_eq!(code, 0, "{err}");
    assert!(out.starts_with("Added task: call mum ("), "{out}");
    assert!(out.ends_with("(undo: aq undo)"), "{out}");

    let tasks = ws.get("/tasks").unwrap().body;
    let task = &tasks.as_array().unwrap()[0];
    assert_eq!(task["title"], "call mum");
    assert_eq!(task["status"], "planned");
    assert!(
        task["due_on"].is_string() && task["scheduled_at"].is_string(),
        "{task}"
    );
    let id = task["id"].as_str().unwrap().to_string();

    let activity = ws.get("/activity").unwrap();
    activity
        .same("/receipts/0/items/0/record_type", json!("Task"))
        .unwrap();
    activity
        .same("/receipts/0/items/0/record_id", json!(id))
        .unwrap();
    activity
        .same("/receipts/0/items/0/action", json!("created"))
        .unwrap();

    let (code, out, _) = aq.run(&["undo"]);
    assert_eq!((code, out.as_str()), (0, "Deleted task: call mum"));
    ws.get(&format!("/tasks/{id}"))
        .unwrap()
        .status(404)
        .unwrap();
    let (code, _, err) = aq.run(&["undo"]);
    assert_eq!((code, err.as_str()), (1, "aq: aq has no change to undo"));
}

/// Focus and search with only the scopes `aq login` asks for.
#[test]
fn focus_and_search_work_with_aq_scopes() {
    let Some((env, base)) = setup() else { return };
    let ws = env.workspace().unwrap();
    let aq = Aq::signed_in(&env, &ws, &base, "focus");
    ws.create("/tasks", json!({ "title": "Write the draft" }))
        .unwrap();

    let (code, out, err) = aq.run(&["focus", "start", "write the draft"]);
    assert_eq!(
        (code, out.as_str()),
        (0, "Focusing on Write the draft (stop: aq focus stop)"),
        "{err}"
    );
    let (_, out, _) = aq.run(&["focus"]);
    assert!(
        out.starts_with("Focusing on Write the draft since "),
        "{out}"
    );
    let (code, _, err) = aq.run(&["focus", "start", "write the draft"]);
    assert_eq!(code, 1);
    assert!(
        err.starts_with("aq: already focusing on Write the draft"),
        "{err}"
    );
    let (code, out, _) = aq.run(&["focus", "stop"]);
    assert_eq!(
        (code, out.as_str()),
        (0, "Stopped focusing on Write the draft")
    );

    let (code, out, err) = aq.run(&["search", "draft"]);
    assert_eq!(
        (code, out.as_str()),
        (0, "Tasks:\n  Write the draft"),
        "{err}"
    );
}

#[test]
fn today_answers_the_server_record() {
    let Some((env, base)) = setup() else { return };
    let ws = env.workspace().unwrap();
    let aq = Aq::signed_in(&env, &ws, &base, "today");
    ws.create(
        "/tasks",
        json!({ "title": "Pay rent", "due_on": chrono_today() }),
    )
    .unwrap();
    let answer = aq.json(&["today"]);
    assert!(answer["date"].is_string(), "{answer}");
    let (code, out, _) = aq.run(&["today"]);
    assert_eq!(code, 0);
    assert!(out.contains("Due:\n  Pay rent (today)"), "{out}");
}

/// Today in the contract workspace's zone, UTC.
fn chrono_today() -> String {
    chrono::Utc::now().date_naive().to_string()
}

#[test]
fn log_writes_to_the_daily_journal_and_undoes() {
    let Some((env, base)) = setup() else { return };
    let ws = env.workspace().unwrap();
    let aq = Aq::signed_in(&env, &ws, &base, "log");

    let (code, out, err) = aq.run(&["log", "walked", "the", "dog"]);
    assert_eq!(code, 0, "{err}");
    assert!(out.ends_with("(undo: aq undo)"), "{out}");
    let daily = ws.get("/pages/daily").unwrap().body;
    let body = daily["body"].as_str().unwrap();
    assert!(body.contains("## Journal\n\n**"), "{body}");
    assert!(body.trim_end().ends_with("** walked the dog"), "{body}");

    let (code, _, err) = aq.run(&["undo"]);
    assert_eq!(code, 0, "{err}");
    let after = ws.get("/pages/daily").unwrap().body;
    assert!(!after["body"].as_str().unwrap().contains("walked the dog"));
}

#[test]
fn note_append_finds_by_title_and_refuses_an_encrypted_note() {
    let Some((env, base)) = setup() else { return };
    let ws = env.workspace().unwrap();
    let aq = Aq::signed_in(&env, &ws, &base, "note");
    let id = ws
        .create(
            "/pages",
            json!({ "title": "Reading list", "body": "- Dune\n" }),
        )
        .unwrap();

    let (code, out, err) = aq.run(&["note", "append", "reading list", "- Piranesi"]);
    assert_eq!(code, 0, "{err}");
    assert_eq!(out, "Added to Reading list (undo: aq undo)");
    let page = ws.get(&format!("/pages/{id}")).unwrap().body;
    assert_eq!(page["body"], "- Dune\n\n- Piranesi\n");
    aq.run(&["undo"]);
    let page = ws.get(&format!("/pages/{id}")).unwrap().body;
    assert_eq!(page["body"], "- Dune\n");

    // A note only a device with the key can read.
    env.exec(
        sqlx::query("UPDATE pages SET ciphertext = 'v1.AAAA.AAAA', key_version = 1, body = '' WHERE id = $1::uuid")
            .bind(id.clone()),
    )
    .unwrap();
    let (code, _, err) = aq.run(&["note", "append", &id, "secret"]);
    assert_eq!(code, 1);
    assert_eq!(
        err,
        "aq: this note is end-to-end encrypted; change it on a device that holds the key"
    );
}

/// Pages encrypted for the workspace, as turning encryption on records it
/// (`cases/keys.rs` `install`).
fn encrypt_pages(env: &Env, ws: &Workspace) {
    env.exec(
        sqlx::query(
            "INSERT INTO extension_installs (account_id, extension_id, name, version, declaration, \
             encrypted_collections, created_at, updated_at) VALUES ($1, 'aquamarine', 'Aquamarine', '1.0.0', '{}', $2, now(), now())",
        )
        .bind(ws.account_id)
        .bind(json!({ "pages": 1 })),
    )
    .unwrap();
}

const REFUSED: &str =
    "aq: this note is end-to-end encrypted; change it on a device that holds the key";

#[test]
fn an_encrypted_workspace_keeps_no_text_aq_sent() {
    let Some((env, base)) = setup() else { return };
    let ws = env.workspace().unwrap();
    let aq = Aq::signed_in(&env, &ws, &base, "sealed");
    let id = ws
        .create("/pages", json!({ "title": "Plans", "body": "- a\n" }))
        .unwrap();
    encrypt_pages(&env, &ws);

    // No daily note yet: the server will not make one without the key.
    let (code, _, err) = aq.run(&["log", "secret entry"]);
    assert_eq!((code, err.as_str()), (1, REFUSED));
    let (code, _, err) = aq.run(&["note", "append", "Plans", "secret line"]);
    assert_eq!((code, err.as_str()), (1, REFUSED));

    let kept: i64 = env
        .scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM pages WHERE account_id = $1 \
                 AND (body LIKE '%secret%' OR coalesce(title, '') LIKE '%secret%')",
            )
            .bind(ws.account_id),
        )
        .unwrap();
    assert_eq!(kept, 0);
    let page = ws.get(&format!("/pages/{id}")).unwrap().body;
    assert_eq!(page["body"], "- a\n");
}

#[test]
fn login_by_emailed_code_saves_a_limited_token_only_its_user_reads() {
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;
    use std::process::Stdio;

    let Some((env, base)) = setup() else { return };
    if std::env::var("CONTRACT_MAIL_DIR").is_err() {
        return;
    }
    let ws = env.workspace().unwrap();
    let dir = std::env::temp_dir().join(format!("aq-test-{}-login", std::process::id()));
    let state = dir.join("state").join("aq.json");
    aquamarine_contract::mail::forget(&ws.email);
    let mut child = Command::new(env!("CARGO_BIN_EXE_aq"))
        .args(["login", "--server", &base, "--email", &ws.email])
        .env("AQ_STATE", &state)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let code = aquamarine_contract::mail::to(&ws.email)
        .unwrap()
        .subject
        .rsplit(' ')
        .next()
        .unwrap_or_default()
        .to_string();
    writeln!(child.stdin.take().unwrap(), "{code}").unwrap();
    let out = child.wait_with_output().unwrap();
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(
        stdout.trim(),
        format!("Signed in to Kim's workspace on {base}.")
    );

    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&state), 0o600);
    assert_eq!(mode(state.parent().unwrap()), 0o700);
    let saved: Value = serde_json::from_slice(&std::fs::read(&state).unwrap()).unwrap();
    let token = saved["token"].as_str().unwrap();
    assert!(!stdout.contains(token));

    let digest = aquamarine_contract::token_digest(token);
    let scopes: Option<Vec<String>> = env
        .scalar(
            sqlx::query_scalar(
                "SELECT scopes FROM sessions WHERE token = $1 AND name = 'aq command line'",
            )
            .bind(digest.clone()),
        )
        .unwrap();
    assert_eq!(scopes.unwrap(), SCOPES);
    let account: Option<String> = env
        .scalar(
            sqlx::query_scalar("SELECT account_id::text FROM sessions WHERE token = $1")
                .bind(digest),
        )
        .unwrap();
    assert_eq!(account, Some(ws.account()));

    let aq = Aq { state };
    let (code, out, err) = aq.run(&["add", "water", "the", "ferns"]);
    assert_eq!(code, 0, "{err}");
    assert!(out.starts_with("Added task: water the ferns"), "{out}");
    let _ = std::fs::remove_dir_all(&dir);
}
