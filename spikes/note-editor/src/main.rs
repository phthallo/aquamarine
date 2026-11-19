//! Interactive try-out. Built only with `--features window`.

#[cfg(feature = "window")]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use slint::ComponentHandle;
    let path = std::env::args().nth(1).unwrap_or_else(|| concat!(env!("CARGO_MANIFEST_DIR"), "/tests/corpus/obsidian.md").into());
    let text = std::fs::read_to_string(&path)?;
    let ui = note_editor_spike::ui::Ui::new(&text)?;
    ui.window.run()?;
    let out = ui.state.borrow().text().to_string();
    if out != text {
        let saved = format!("{path}.edited");
        std::fs::write(&saved, out)?;
        eprintln!("changed text written to {saved}");
    }
    Ok(())
}

#[cfg(not(feature = "window"))]
fn main() {
    eprintln!("build with --features window to open the editor");
}
