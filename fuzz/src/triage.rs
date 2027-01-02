//! Tells the cases that the loosened forms cause from those that the start
//! commit has as well. Each loosened form in the saved note becomes its twin
//! that the start commit keeps: a whole tag without its attributes, a link's
//! address without its spaces, a definition's harmless address `/a`, an image of a closed label without its `!`.
//! Then the start commit's filter runs on that text. An address that still
//! loads gets through a rule that was there before.
/// A block that the note had as it is stays, as both filters leave it alone.
pub fn twin(text: &str, stored: &str, bad: &[String]) -> String {
    let blocks: Vec<String> = text.split("\n\n").map(|b| if stored.split("\n\n").any(|s| s.trim_end() == b.trim_end()) { b.to_string() } else { block(b, bad) }).collect();
    blocks.join("\n\n")
}
fn block(text: &str, bad: &[String]) -> String {
    let mut out = String::new();
    let mut i = 0;
    while i < text.len() {
        let rest = &text[i..];
        if rest.starts_with('<') && !out.ends_with("](") {
            if let Some(end) = rest.find('>') {
                let tag = &rest[..=end];
                let name: String = tag[1..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
                if !name.is_empty() && name.len() + 2 < tag.len() && tag[1 + name.len()..].starts_with([' ', '/', '\t', '\n']) && !tag[1..].contains('<') && !bad.iter().any(|b| tag.to_lowercase().contains(b.as_str())) {
                    out += &format!("<{name}>"); i += tag.len(); continue;
                }
            }
        }
        if rest.starts_with("](<") && let Some(end) = rest.find(">)") && !rest[3..end].contains(['<', '\n', ':']) {
            out += "](x)"; i += end + 2; continue;
        }
        // `[c]: /a` is a definition that the start commit keeps.
        if let Some(after) = rest.strip_prefix("]: ") {
            let len = after.find([' ', '\n', '\r']).unwrap_or(after.len());
            if after[..len].contains(|c: char| !c.is_alphanumeric() && !"/.-_%#~".contains(c)) && !after[..len].contains("//") { out += "]: /a"; i += 3 + len; continue; }
        }
        let c = rest.chars().next().unwrap();
        out.push(c); i += c.len_utf8();
    }
    out
}
