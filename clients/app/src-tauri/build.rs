use std::{fs, path::Path};

// The app's own commands need a permission like plugin commands do, so only
// windows a capability names (capabilities/default.json: the main window,
// loading the app's own files) can call them; a frame or another window
// cannot reach the keys.
const COMMANDS: &[&str] = &[
    "open_workspace_folder",
    "first_instance",
    "crash_pending",
    "create_workspace_folder",
    "keep_workspace_folder",
    "forget_workspace_folder",
    "device_key_public",
    "device_key_create",
    "device_key_import",
    "keys_load",
    "keys_trust_approval",
    "keys_create",
    "keys_commit",
    "keys_approve",
    "keys_rotate",
    "keys_verify_member",
    "keys_safety_number",
    "keys_recover",
    "keys_recovery_code",
    "keys_open",
    "keys_seal",
    "keys_rekey",
    "keys_share",
    "keys_key_token",
    "keys_workflow_key",
    "keys_workflow_keys",
    "keys_open_held",
    "keys_forget",
    "session_token_get",
    "session_token_set",
    "workspace_folder_op",
    "quit_hold",
    "tray_status",
    "launcher_hide",
    "launcher_open",
    "launcher_clipboard_url",
    "launcher_key",
    "activity_status",
    "activity_set",
    "activity_spans",
    "activity_clear",
    "speech_status",
    "speech_start",
    "speech_stop",
    "speech_download",
    "speech_cancel",
    "speech_remove",
];

fn rust_files(dir: &Path, out: &mut Vec<String>) {
    for entry in fs::read_dir(dir).expect("read src") {
        let path = entry.expect("read src entry").path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(fs::read_to_string(&path).expect("read source file"));
        }
    }
}

// Names of the functions marked #[tauri::command] in one source file.
fn command_fns(source: &str) -> Vec<String> {
    let mut names = Vec::new();
    let mut lines = source.lines();
    while let Some(line) = lines.next() {
        if !line.trim_start().starts_with("#[tauri::command") {
            continue;
        }
        let signature = lines.by_ref().find(|l| l.contains("fn ")).expect("fn after #[tauri::command]");
        let rest = &signature[signature.find("fn ").unwrap() + 3..];
        let end = rest.find(|c: char| !(c.is_alphanumeric() || c == '_')).unwrap_or(rest.len());
        names.push(rest[..end].to_string());
    }
    names
}

// A command missing from COMMANDS, the invoke handler or every capability is
// refused at run time with no build error, so the build checks all three.
fn check_commands() {
    let mut sources = Vec::new();
    rust_files(Path::new("src"), &mut sources);
    let mut defined: Vec<String> = sources.iter().flat_map(|s| command_fns(s)).collect();
    defined.sort();
    let mut listed: Vec<String> = COMMANDS.iter().map(|c| c.to_string()).collect();
    listed.sort();
    assert_eq!(defined, listed, "COMMANDS in build.rs must list every #[tauri::command]");

    let lib = fs::read_to_string("src/lib.rs").expect("read src/lib.rs");
    let start = lib.find("generate_handler![").expect("generate_handler! in lib.rs");
    let body = &lib[start + "generate_handler![".len()..];
    // An entry may carry a #[cfg(...)] attribute.
    let mut handled: Vec<String> = body[..body.find("])").unwrap()]
        .split(',')
        .map(|p| p.rsplit(']').next().unwrap().trim().rsplit("::").next().unwrap().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    handled.sort();
    assert_eq!(handled, listed, "generate_handler! in lib.rs must list every command in COMMANDS");

    let mut capabilities = String::new();
    for entry in fs::read_dir("capabilities").expect("read capabilities") {
        capabilities.push_str(&fs::read_to_string(entry.expect("read capability").path()).expect("read capability file"));
    }
    for command in COMMANDS {
        let permission = format!("\"allow-{}\"", command.replace('_', "-"));
        assert!(capabilities.contains(&permission), "no capability grants {permission}");
    }
}

// whisper.cpp built for this machine alone would stop on an older processor.
fn check_whisper_flags() {
    println!("cargo:rerun-if-env-changed=GGML_NATIVE");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        let native = std::env::var("GGML_NATIVE");
        assert_eq!(native.as_deref(), Ok("OFF"), "run cargo in clients/app/src-tauri, so that it reads .cargo/config.toml");
    }
}

fn main() {
    check_whisper_flags();
    println!("cargo:rerun-if-changed=src");
    println!("cargo:rerun-if-changed=capabilities");
    check_commands();
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)))
        .expect("failed to run the Tauri build script");
}
