#[path = "lint/labels.rs"]
mod labels;

fn main() {
    println!("cargo:rerun-if-changed=lint");
    println!("cargo:rerun-if-changed=ui");
    let ui = std::path::Path::new("ui");
    for path in labels::slint_files(ui) {
        println!("cargo:rerun-if-changed={}", path.display());
    }
    let errors = labels::check_dir(ui);
    if !errors.is_empty() {
        panic!("accessibility lint failed:\n{}", errors.join("\n"));
    }

    write_preset_list();
    // Element debug info lets the behaviour tests find controls by their
    // accessible name; release builds leave it out.
    let debug = std::env::var("PROFILE").is_ok_and(|p| p == "debug");
    let config = slint_build::CompilerConfiguration::new().with_debug_info(debug);
    slint_build::compile_with_config("ui/gallery.slint", config).expect("Slint compile");
}

/// Embeds every `themes/*.json` file, named by its file stem.
fn write_preset_list() {
    println!("cargo:rerun-if-changed=themes");
    let dir = std::fs::canonicalize("themes").expect("themes directory");
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .expect("themes directory")
        .map(|e| e.expect("themes entry").path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    let mut out = String::from("const PRESET_SOURCES: &[(&str, &str)] = &[\n");
    for path in files {
        println!("cargo:rerun-if-changed={}", path.display());
        let id = path.file_stem().expect("file name").to_string_lossy();
        out.push_str(&format!(
            "    ({id:?}, include_str!({:?})),\n",
            path.display().to_string()
        ));
    }
    out.push_str("];\n");
    let target =
        std::path::Path::new(&std::env::var("OUT_DIR").expect("OUT_DIR")).join("presets.rs");
    std::fs::write(target, out).expect("write presets.rs");
}
