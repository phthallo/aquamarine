#[path = "../aquamarine-kit/lint/labels.rs"]
mod labels;

use std::collections::HashMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

fn main() {
    let kit_ui = PathBuf::from(std::env::var("DEP_AQUAMARINE_KIT_UI").expect("aquamarine-kit ui"));
    let out = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let ui = std::fs::canonicalize("ui").expect("ui directory");
    println!("cargo:rerun-if-changed=ui");
    println!("cargo:rerun-if-changed=ui/screens");
    for path in labels::slint_files(&kit_ui) {
        println!("cargo:rerun-if-changed={}", path.display());
    }
    for path in labels::slint_files(&ui) {
        println!("cargo:rerun-if-changed={}", path.display());
    }
    let errors = labels::check_dir(&ui, &[&kit_ui]);
    if !errors.is_empty() {
        panic!("accessibility lint failed:\n{}", errors.join("\n"));
    }

    let screens = screens(&ui.join("screens"));
    let host = out.join("screens.slint");
    std::fs::write(&host, screen_host(&screens)).expect("write screens.slint");

    // Element debug info lets the behaviour tests find controls by their
    // accessible name; release builds leave it out.
    let debug = std::env::var("PROFILE").is_ok_and(|p| p == "debug");
    let config = slint_build::CompilerConfiguration::new()
        .with_library_paths(HashMap::from([
            ("kit".to_string(), kit_ui),
            ("screens".to_string(), host),
        ]))
        .with_debug_info(debug);
    // The Slint generator reads this variable in this process.
    if std::env::var_os("CARGO_FEATURE_SLINT_LIVE_PREVIEW").is_some() {
        // SAFETY: the build script is single threaded.
        unsafe { std::env::set_var("SLINT_LIVE_PREVIEW", "1") };
    }
    slint_build::compile_with_config("ui/app.slint", config).expect("Slint compile");
}

struct ScreenFile {
    name: String,
    path: PathBuf,
    globals: Vec<String>,
}

/// Every `ui/screens/<name>.slint`, which exports `component Screen` and
/// any globals its Rust module sets.
fn screens(dir: &Path) -> Vec<ScreenFile> {
    let mut found = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return found;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().is_none_or(|e| e != "slint") {
            continue;
        }
        let name = path.file_stem().unwrap().to_string_lossy().into_owned();
        let source = std::fs::read_to_string(&path).expect("read screen");
        let globals = source
            .lines()
            .filter_map(|line| line.trim_start().strip_prefix("export global "))
            .filter_map(|rest| {
                rest.split(|c: char| !(c.is_alphanumeric() || c == '_' || c == '-'))
                    .next()
            })
            .map(str::to_string)
            .collect();
        found.push(ScreenFile {
            name,
            path,
            globals,
        });
    }
    found.sort_by(|a, b| a.name.cmp(&b.name));
    found
}

/// `ScreenHost` shows the screen named `screen`; `built` is false when no
/// file in ui/screens has that name. The screens' globals are re-exported
/// so app.slint can export them to Rust.
fn screen_host(screens: &[ScreenFile]) -> String {
    let mut s = String::new();
    for screen in screens {
        let path = screen.path.display().to_string();
        writeln!(
            s,
            "import {{ Screen as Screen_{} }} from {path:?};",
            screen.name
        )
        .unwrap();
        if !screen.globals.is_empty() {
            writeln!(
                s,
                "export {{ {} }} from {path:?};",
                screen.globals.join(", ")
            )
            .unwrap();
        }
    }
    let names: Vec<String> = screens
        .iter()
        .map(|screen| format!("root.screen == {:?}", screen.name))
        .collect();
    let built = if names.is_empty() {
        "false".to_string()
    } else {
        names.join(" || ")
    };
    writeln!(s, "export component ScreenHost {{").unwrap();
    writeln!(s, "    in property <string> screen;").unwrap();
    writeln!(s, "    out property <bool> built: {built};").unwrap();
    for screen in screens {
        writeln!(
            s,
            "    if root.screen == {:?}: Screen_{} {{ width: root.width; height: root.height; }}",
            screen.name, screen.name
        )
        .unwrap();
    }
    writeln!(s, "}}").unwrap();
    s
}
