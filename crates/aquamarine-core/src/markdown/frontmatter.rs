use super::scan::js_trim;

/// The YAML block at the top of a note, as written, and the keys the app
/// reads from it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frontmatter {
    /// The block from the opening `---` to the line break after the closing
    /// `---`.
    pub raw: String,
    /// Each key once, in the order first written, with the value of its last
    /// line. A `[a, b]` value loses its brackets, and indented `- item`
    /// lines under a key are joined with ", ". This is the client's reading
    /// (`properties` in `markdown.ts`), not a YAML parser.
    pub properties: Vec<(String, String)>,
}

impl Frontmatter {
    pub(crate) fn new(raw: &str) -> Frontmatter {
        Frontmatter {
            raw: raw.to_string(),
            properties: properties(raw),
        }
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.properties
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
    }
}

fn properties(raw: &str) -> Vec<(String, String)> {
    let mut entries: Vec<(String, String)> = Vec::new();
    for line in raw.split('\n') {
        if js_trim(line).is_empty() || line.starts_with("---") {
            continue;
        }
        if let (Some(item), Some(last)) = (list_item(line), entries.last_mut()) {
            let item = js_trim(item);
            if !item.is_empty() {
                if !last.1.is_empty() {
                    last.1.push_str(", ");
                }
                last.1.push_str(item);
            }
            continue;
        }
        let Some(colon) = line.find(':').filter(|&c| c > 0) else {
            continue;
        };
        let key = js_trim(&line[..colon]);
        if key.is_empty() {
            continue;
        }
        entries.push((key.to_string(), js_trim(&line[colon + 1..]).to_string()));
    }
    let mut out: Vec<(String, String)> = Vec::new();
    for (key, value) in entries {
        let value = match value.strip_prefix('[').and_then(|v| v.strip_suffix(']')) {
            Some(inner) => inner.to_string(),
            None => value,
        };
        match out.iter_mut().find(|(k, _)| *k == key) {
            Some(existing) => existing.1 = value,
            None => out.push((key, value)),
        }
    }
    out
}

/// `^\s+-\s*(.*)$` without the `m` or `s` flag: the item text, which may not
/// hold a line terminator.
fn list_item(line: &str) -> Option<&str> {
    let rest = line.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    if rest.len() == line.len() {
        return None;
    }
    let item = rest.strip_prefix('-')?;
    let item = item.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    (!item.contains(['\r', '\u{2028}', '\u{2029}'])).then_some(item)
}
