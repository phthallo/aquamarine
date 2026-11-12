#[path = "../aquamarine-kit/lint/labels.rs"]
mod labels;

use std::collections::HashMap;
use std::path::PathBuf;

fn main() {
    let kit_ui = PathBuf::from(std::env::var("DEP_AQUAMARINE_KIT_UI").expect("aquamarine-kit ui"));
    println!("cargo:rerun-if-changed=ui");
    // Cargo does not rerun this script when only the kit's .slint files change.
    for path in labels::slint_files(&kit_ui) {
        println!("cargo:rerun-if-changed={}", path.display());
    }
    let ui = std::path::Path::new("ui");
    for path in labels::slint_files(ui) {
        println!("cargo:rerun-if-changed={}", path.display());
    }
    let errors = labels::check_dir(ui, &[&kit_ui]);
    if !errors.is_empty() {
        panic!("accessibility lint failed:\n{}", errors.join("\n"));
    }

    // Element debug info lets the behaviour tests find controls by their
    // accessible name; release builds leave it out.
    let debug = std::env::var("PROFILE").is_ok_and(|p| p == "debug");
    let config = slint_build::CompilerConfiguration::new()
        .with_library_paths(HashMap::from([("kit".to_string(), kit_ui)]))
        .with_debug_info(debug);
    slint_build::compile_with_config("ui/gallery.slint", config).expect("Slint compile");
}
