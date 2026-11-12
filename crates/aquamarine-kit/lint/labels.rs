//! The kit's label lint, shared by build.rs and tests/label_lint.rs.
//!
//! Slint has no required properties. Every component that declares
//! `in property <string> label` (or `title`, for headed containers) with no
//! default is a labelled component, and each instance of one must bind that
//! property to something other than an empty string; it is the accessible
//! name, so this lint is what makes it required.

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

/// Properties that name a component for assistive technology.
const NAMES: [&str; 2] = ["label", "title"];

/// The components in `source` that declare an `in` or `in-out` string
/// property from `NAMES` with no default value, each with that property.
pub fn labelled_components(source: &str, path: &str) -> Vec<(String, String)> {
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
        let declared_name = element
            .children()
            .filter(|c| c.kind() == SyntaxKind::PropertyDeclaration)
            .find_map(|p| {
                let declared = p
                    .children()
                    .find(|c| c.kind() == SyntaxKind::DeclaredIdentifier)
                    .map(|d| d.text().to_string().trim().to_string())
                    .filter(|d| NAMES.contains(&d.as_str()))?;
                let text = p.text().to_string();
                let input = text.trim_start().starts_with("in ")
                    || text.trim_start().starts_with("in-out ");
                let defaulted = p
                    .children()
                    .any(|c| c.kind() == SyntaxKind::BindingExpression);
                (input && !defaulted && text.contains("<string>")).then_some(declared)
            });
        if let Some(property) = declared_name {
            names.push((name, property));
        }
    }
    names
}

/// One message per instance of a `labelled` component in `source` that has
/// no non-empty binding for its naming property.
pub fn unlabelled(source: &str, path: &str, labelled: &[(String, String)]) -> Vec<String> {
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
        let Some((_, property)) = labelled.iter().find(|(component, _)| *component == name) else {
            continue;
        };
        let has_label = node.children().any(|c| {
            let is_binding = matches!(c.kind(), SyntaxKind::Binding | SyntaxKind::TwoWayBinding);
            let named_label = first_identifier(&c).is_some_and(|t| t == *property);
            let text = c.text().to_string();
            let value = text.split_once(':').map(|(_, v)| v).unwrap_or("");
            let empty = value.trim().trim_end_matches(';').trim() == "\"\"";
            is_binding && named_label && !empty
        });
        if !has_label {
            let offset: usize = node.text_range().start().into();
            let line = source[..offset].matches('\n').count() + 1;
            errors.push(format!(
                "{path}:{line}: {name} needs a non-empty `{property}`"
            ));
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
    let labelled: Vec<(String, String)> = sources
        .iter()
        .flat_map(|(path, source)| labelled_components(source, path))
        .collect();
    sources
        .iter()
        .flat_map(|(path, source)| unlabelled(source, path, &labelled))
        .collect()
}
