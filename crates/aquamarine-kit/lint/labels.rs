//! The kit's label lint, shared by build.rs and tests/label_lint.rs.
//!
//! Slint has no required properties. Every component that declares
//! `in property <string> label` with no default is a labelled component,
//! and each instance
//! of one must bind `label` to something other than an empty string; the
//! label is the accessible name, so this lint is what makes it required.

use i_slint_compiler::diagnostics::BuildDiagnostics;
use i_slint_compiler::parser::{self, SyntaxKind, SyntaxNode};

fn parse(source: &str, path: &str) -> SyntaxNode {
    let mut diag = BuildDiagnostics::default();
    parser::parse(
        source.to_string(),
        Some(std::path::Path::new(path)),
        &mut diag,
    )
}

fn first_identifier(node: &SyntaxNode) -> Option<String> {
    node.children_with_tokens()
        .filter_map(|t| t.into_token())
        .find(|t| t.kind() == SyntaxKind::Identifier)
        .map(|t| t.text().to_string())
}

/// Names of the components in `source` that declare an `in` or `in-out`
/// string property called `label` with no default value.
pub fn labelled_components(source: &str, path: &str) -> Vec<String> {
    let root = parse(source, path);
    let mut names = Vec::new();
    for component in root
        .descendants()
        .filter(|n| n.kind() == SyntaxKind::Component)
    {
        let Some(name) = component
            .children()
            .find(|c| c.kind() == SyntaxKind::DeclaredIdentifier)
            .map(|d| d.text().to_string().trim().to_string())
        else {
            continue;
        };
        let Some(element) = component
            .children()
            .find(|c| c.kind() == SyntaxKind::Element)
        else {
            continue;
        };
        let declares_label = element
            .children()
            .filter(|c| c.kind() == SyntaxKind::PropertyDeclaration)
            .any(|p| {
                let declared = p
                    .children()
                    .find(|c| c.kind() == SyntaxKind::DeclaredIdentifier)
                    .is_some_and(|d| d.text().to_string().trim() == "label");
                let text = p.text().to_string();
                let input = text.trim_start().starts_with("in ")
                    || text.trim_start().starts_with("in-out ");
                let defaulted = p
                    .children()
                    .any(|c| c.kind() == SyntaxKind::BindingExpression);
                declared && input && !defaulted && text.contains("<string>")
            });
        if declares_label {
            names.push(name);
        }
    }
    names
}

/// One message per instance of a `labelled` component in `source` that has
/// no non-empty `label` binding.
pub fn unlabelled(source: &str, path: &str, labelled: &[String]) -> Vec<String> {
    let root = parse(source, path);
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
        if !labelled.contains(&name) {
            continue;
        }
        let has_label = node.children().any(|c| {
            let is_binding = matches!(c.kind(), SyntaxKind::Binding | SyntaxKind::TwoWayBinding);
            let named_label = first_identifier(&c).is_some_and(|t| t == "label");
            let text = c.text().to_string();
            let value = text.split_once(':').map(|(_, v)| v).unwrap_or("");
            let empty = value.trim().trim_end_matches(';').trim() == "\"\"";
            is_binding && named_label && !empty
        });
        if !has_label {
            let offset: usize = node.text_range().start().into();
            let line = source[..offset].matches('\n').count() + 1;
            errors.push(format!("{path}:{line}: {name} needs a non-empty `label`"));
        }
    }
    errors
}

/// Every `.slint` file under `dir`, sorted.
pub fn slint_files(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    let mut files = Vec::new();
    let mut pending = vec![dir.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(&dir).expect("readable ui directory") {
            let path = entry.expect("ui entry").path();
            if path.is_dir() {
                pending.push(path);
            } else if path.extension().is_some_and(|e| e == "slint") {
                files.push(path);
            }
        }
    }
    files.sort();
    files
}

/// Runs the lint over every `.slint` file under `dir` and returns the
/// errors.
pub fn check_dir(dir: &std::path::Path) -> Vec<String> {
    let sources: Vec<(String, String)> = slint_files(dir)
        .into_iter()
        .map(|p| {
            let source = std::fs::read_to_string(&p).expect("readable .slint file");
            (p.display().to_string(), source)
        })
        .collect();
    let labelled: Vec<String> = sources
        .iter()
        .flat_map(|(path, source)| labelled_components(source, path))
        .collect();
    sources
        .iter()
        .flat_map(|(path, source)| unlabelled(source, path, &labelled))
        .collect()
}
