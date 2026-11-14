//! The kit's label lint, shared by build.rs and tests/label_lint.rs.
//!
//! Slint has no required properties. Every component that declares
//! `in property <string> label` (or `title`, for headed containers, or
//! `summary`, for charts) with no default is a labelled component, and each
//! instance of one must bind that property to something other than an empty
//! string; it is the accessible name or description, so this lint is what
//! makes it required.

use i_slint_compiler::diagnostics::BuildDiagnostics;
use i_slint_compiler::parser::{self, SyntaxKind, SyntaxNode};
use i_slint_compiler::source_path::SourcePath;

fn parse(source: &str, path: &str) -> SyntaxNode {
    let mut diag = BuildDiagnostics::default();
    parser::parse(source.to_string(), Some(SourcePath::new(path)), &mut diag)
}

fn first_identifier(node: &SyntaxNode) -> Option<String> {
    node.children_with_tokens()
        .filter_map(|t| t.into_token())
        .find(|t| t.kind() == SyntaxKind::Identifier)
        .map(|t| t.text().to_string())
}

/// Whether `element` binds `property` to something other than "".
fn binds(element: &SyntaxNode, property: &str) -> bool {
    element.children().any(|c| {
        let is_binding = matches!(c.kind(), SyntaxKind::Binding | SyntaxKind::TwoWayBinding);
        let named = first_identifier(&c).is_some_and(|t| t == property);
        let text = c.text().to_string();
        let value = text.split_once(':').map(|(_, v)| v).unwrap_or("");
        let empty = value.trim().trim_end_matches(';').trim() == "\"\"";
        is_binding && named && !empty
    })
}

/// Properties that name or describe a component for assistive technology.
const NAMES: [&str; 3] = ["label", "title", "summary"];

/// The components in `source` that declare an `in` or `in-out` string
/// property from `NAMES` with no default value, one entry per property.
/// A component that inherits a labelled one in the same source needs the
/// same properties.
pub fn labelled_components(source: &str, path: &str) -> Vec<(String, String)> {
    let root = parse(source, path);
    let mut names: Vec<(String, String)> = Vec::new();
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
        let base = element
            .children()
            .find(|c| c.kind() == SyntaxKind::QualifiedName)
            .map(|q| q.text().to_string().trim().to_string());
        let inherited: Vec<(String, String)> = names
            .iter()
            .filter(|(component, property)| {
                Some(component) == base.as_ref() && !binds(&element, property)
            })
            .map(|(_, property)| (name.clone(), property.clone()))
            .collect();
        names.extend(inherited);
        let declared = element
            .children()
            .filter(|c| c.kind() == SyntaxKind::PropertyDeclaration)
            .filter_map(|p| {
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
        names.extend(declared.map(|property| (name.clone(), property)));
    }
    names
}

/// One message per instance of a `labelled` component in `source` that has
/// no non-empty binding for its naming property.
pub fn unlabelled(source: &str, path: &str, labelled: &[(String, String)]) -> Vec<String> {
    let root = parse(source, path);
    let mut errors = Vec::new();
    // A component's root element is what it inherits, not an instance.
    for node in root.descendants().filter(|n| {
        n.kind() == SyntaxKind::Element
            && n.parent().is_none_or(|p| p.kind() != SyntaxKind::Component)
    }) {
        let Some(name) = node
            .children()
            .find(|c| c.kind() == SyntaxKind::QualifiedName)
            .map(|q| q.text().to_string().trim().to_string())
        else {
            continue;
        };
        for (_, property) in labelled.iter().filter(|(component, _)| *component == name) {
            if !binds(&node, property) {
                let offset: usize = node.text_range().start().into();
                let line = source[..offset].matches('\n').count() + 1;
                errors.push(format!(
                    "{path}:{line}: {name} needs a non-empty `{property}`"
                ));
            }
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

fn read_sources(dir: &std::path::Path) -> Vec<(String, String)> {
    slint_files(dir)
        .into_iter()
        .map(|p| {
            let source = std::fs::read_to_string(&p).expect("readable .slint file");
            (p.display().to_string(), source)
        })
        .collect()
}

/// Runs the lint over every `.slint` file under `dir` and returns the
/// errors. Components declared under `imported` (another crate's ui
/// directories) count as labelled components but are not checked.
pub fn check_dir(dir: &std::path::Path, imported: &[&std::path::Path]) -> Vec<String> {
    let sources = read_sources(dir);
    let labelled: Vec<(String, String)> = imported
        .iter()
        .flat_map(|d| read_sources(d))
        .chain(sources.iter().cloned())
        .flat_map(|(path, source)| labelled_components(&source, &path))
        .collect();
    sources
        .iter()
        .flat_map(|(path, source)| unlabelled(source, path, &labelled))
        .collect()
}
