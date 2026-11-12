//! Small helpers: ids, timestamps, and what the server would read from a
//! note's body if it could see it.
use crate::crypto;
use crate::markdown;

const LOCAL: &str = "local-";

/// A random version 4 UUID, as the server's ids are.
pub(super) fn uuid() -> String {
    let mut bytes = *crypto::random::<16>();
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

/// The id of a record made on this device that the server has not taken
/// yet.
pub(super) fn local_id() -> String {
    format!("{LOCAL}{}", uuid())
}

pub fn is_local(id: &str) -> bool {
    id.starts_with(LOCAL)
}

/// Milliseconds since the epoch as the server writes times:
/// `2026-11-12T09:11:56.463Z`.
pub(super) fn iso(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rest = ms.rem_euclid(86_400_000);
    let (year, month, day) = civil(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rest / 3_600_000,
        rest / 60_000 % 60,
        rest / 1000 % 60,
        rest % 1000
    )
}

// Howard Hinnant's days_from_civil, inverted.
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// What the server reads from a plain body and cannot read from a sealed
/// one, so a sealed write sends it plain: as `derivedFields` in the web
/// client's markdown.ts.
pub(super) struct Derived {
    pub category: Option<String>,
    pub date: Option<String>,
    pub tags: Vec<String>,
}

pub(super) fn derived(body: &str) -> Derived {
    let document = markdown::parse(body);
    let property = |key: &str| {
        document
            .frontmatter()
            .and_then(|f| f.get(key))
            .map(unquote)
            .filter(|v| !v.is_empty())
    };
    let mut tags: Vec<String> = Vec::new();
    let listed = property("tags").or_else(|| property("tag"));
    for tag in listed.iter().flat_map(|l| l.split(',')) {
        push_unique(&mut tags, tag.trim().trim_start_matches('#'));
    }
    for tag in inline_tags(body, document.body_offset(), document.code()) {
        push_unique(&mut tags, tag);
    }
    Derived {
        category: property("category"),
        date: property("date"),
        tags,
    }
}

fn unquote(value: &str) -> String {
    let value = value.strip_prefix(['"', '\'']).unwrap_or(value);
    value.strip_suffix(['"', '\'']).unwrap_or(value).to_string()
}

pub(super) fn push_unique(list: &mut Vec<String>, value: &str) {
    if !value.is_empty() && !list.iter().any(|v| v == value) {
        list.push(value.to_string());
    }
}

// The web client's TAG pattern,
// /(?<![\w\/&#])#(?=[\w\/-]*[^\d\W])([\p{L}\p{N}_][\p{L}\p{N}_\/-]*)/gu,
// outside code and frontmatter. `\w` there is ASCII only.
fn inline_tags<'a>(
    source: &'a str,
    from: usize,
    code: &'a [std::ops::Range<usize>],
) -> impl Iterator<Item = &'a str> {
    let ascii_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let tag_char = |c: char| c.is_alphanumeric() || c == '_' || c == '/' || c == '-';
    source[from..]
        .char_indices()
        .map(move |(i, c)| (i + from, c))
        .filter(move |&(i, c)| {
            c == '#'
                && !code.iter().any(|r| r.contains(&i))
                && !source[..i]
                    .chars()
                    .next_back()
                    .is_some_and(|p| ascii_word(p) || matches!(p, '/' | '&' | '#'))
        })
        .filter_map(move |(i, _)| {
            let rest = &source[i + 1..];
            let has_letter = rest
                .chars()
                .take_while(|&c| ascii_word(c) || c == '/' || c == '-')
                .any(|c| c.is_ascii_alphabetic() || c == '_');
            let first = rest.chars().next()?;
            if !has_letter || !(first.is_alphanumeric() || first == '_') {
                return None;
            }
            let end = rest.find(|c: char| !tag_char(c)).unwrap_or(rest.len());
            Some(&rest[..end])
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_matches_the_server_format() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_794_474_716_463), "2026-11-12T09:11:56.463Z");
        assert_eq!(iso(951_782_400_000), "2000-02-29T00:00:00.000Z");
    }

    #[test]
    fn derived_reads_frontmatter_and_inline_tags_outside_code() {
        let body = "---\ncategory: \"Work\"\ndate: 2026-11-12\ntags: [plan, #q4]\n---\n\
                    Notes #idea and #plan, not a#b, &#x27; or `#code`.\n\n```\n#fenced\n```\n#2026 #a/b-c";
        let d = derived(body);
        assert_eq!(d.category.as_deref(), Some("Work"));
        assert_eq!(d.date.as_deref(), Some("2026-11-12"));
        assert_eq!(d.tags, ["plan", "q4", "idea", "a/b-c"]);
    }
}
