use i_slint_compiler::diagnostics::BuildDiagnostics;
use i_slint_compiler::parser::{self, SyntaxKind};

/// Kit components that must be given a non-empty `label`. Slint has no
/// required properties, so this lint is what makes the label required.
const LABELLED_COMPONENTS: &[&str] = &["KitButton"];

/// Returns one message per kit component instance that has no non-empty
/// `label` binding.
fn unlabelled_kit_elements(source: &str, path: &str) -> Vec<String> {
    let mut diag = BuildDiagnostics::default();
    let root = parser::parse(
        source.to_string(),
        Some(std::path::Path::new(path)),
        &mut diag,
    );
    let mut errors = Vec::new();
    for node in root
        .descendants()
        .filter(|n| n.kind() == SyntaxKind::Element)
    {
        let Some(name) = node
            .children()
            .find(|c| c.kind() == SyntaxKind::QualifiedName)
            .map(|q| q.text().to_string().trim().to_string())
        else {
            continue;
        };
        if !LABELLED_COMPONENTS.contains(&name.as_str()) {
            continue;
        }
        let labelled = node.children().any(|c| {
            let is_binding = matches!(c.kind(), SyntaxKind::Binding | SyntaxKind::TwoWayBinding);
            let named_label = c
                .children_with_tokens()
                .filter_map(|t| t.into_token())
                .find(|t| t.kind() == SyntaxKind::Identifier)
                .is_some_and(|t| t.text() == "label");
            let text = c.text().to_string();
            let value = text.split_once(':').map(|(_, v)| v).unwrap_or("");
            let empty = value.trim().trim_end_matches(';').trim() == "\"\"";
            is_binding && named_label && !empty
        });
        if !labelled {
            let offset: usize = node.text_range().start().into();
            let line = source[..offset].matches('\n').count() + 1;
            errors.push(format!("{path}:{line}: {name} needs a non-empty `label`"));
        }
    }
    errors
}

fn main() {
    let bad = "import { KitButton } from \"kit.slint\";\n\
               export component X { KitButton { clicked => {} } KitButton { label: \"\"; } KitButton { label: \"Ok\"; } }";
    assert_eq!(
        unlabelled_kit_elements(bad, "self-test.slint").len(),
        2,
        "label lint self-test"
    );

    let mut errors = Vec::new();
    for entry in std::fs::read_dir("ui").expect("ui directory") {
        let path = entry.expect("ui entry").path();
        if path.extension().is_some_and(|e| e == "slint") {
            println!("cargo:rerun-if-changed={}", path.display());
            let source = std::fs::read_to_string(&path).expect("readable .slint file");
            errors.extend(unlabelled_kit_elements(
                &source,
                &path.display().to_string(),
            ));
        }
    }
    if !errors.is_empty() {
        panic!("accessibility lint failed:\n{}", errors.join("\n"));
    }

    slint_build::compile("ui/gallery.slint").expect("Slint compile");
}
