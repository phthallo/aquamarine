//! Text rules the kit's text fields need and Slint markup cannot express:
//! grapheme boundaries, emoji sequences, paragraph direction and value
//! checks. `install` connects them to the `KitText` global of a component.

use slint::ComponentHandle;
use unicode_bidi::Direction;
use unicode_segmentation::{GraphemeCursor, UnicodeSegmentation};

use crate::{KitText, TextKind};

/// Sets the `KitText` callbacks on `component`. Every window that shows a
/// kit text field needs this; without it the fields fall back to plain
/// TextInput editing and accept any value.
pub fn install<C>(component: &C)
where
    C: ComponentHandle,
    for<'a> KitText<'a>: slint::Global<'a, C>,
{
    let text = component.global::<KitText>();
    text.on_emoji_before(|text, offset| emoji_before(&text, to_index(offset)) as i32);
    text.on_step(|text, offset, forward| step(&text, to_index(offset), forward) as i32);
    text.on_right_to_left(|text| right_to_left(&text));
    text.on_malformed(|kind, text| malformed(kind, &text));
}

fn to_index(offset: i32) -> usize {
    usize::try_from(offset).unwrap_or(0)
}

/// The largest char boundary in `text` at or before `offset`.
fn boundary(text: &str, offset: usize) -> usize {
    let mut at = offset.min(text.len());
    while !text.is_char_boundary(at) {
        at -= 1;
    }
    at
}

fn is_emoji_part(c: char) -> bool {
    matches!(c as u32,
        0x200D | 0xFE0F | 0x20E3
        | 0x1F1E6..=0x1F1FF
        | 0x1F3FB..=0x1F3FF
        | 0xE0020..=0xE007F)
}

/// Byte length of the emoji sequence that ends at `offset`, or 0 when the
/// grapheme before `offset` is a single code point or not an emoji sequence.
pub fn emoji_before(text: &str, offset: usize) -> usize {
    let end = boundary(text, offset);
    let Some((start, cluster)) = text[..end].grapheme_indices(true).next_back() else {
        return 0;
    };
    let multi = cluster.chars().nth(1).is_some();
    if multi && cluster.chars().any(is_emoji_part) {
        end - start
    } else {
        0
    }
}

/// Byte offset of the grapheme boundary after `offset`, or before it when
/// `forward` is false. Stays at the ends of the text.
pub fn step(text: &str, offset: usize, forward: bool) -> usize {
    let at = boundary(text, offset);
    let mut cursor = GraphemeCursor::new(at, text.len(), true);
    let next = if forward {
        cursor.next_boundary(text, 0)
    } else {
        cursor.prev_boundary(text, 0)
    };
    next.ok().flatten().unwrap_or(at)
}

/// Whether the first character with a strong direction is right to left.
pub fn right_to_left(text: &str) -> bool {
    unicode_bidi::get_base_direction(text) == Direction::Rtl
}

/// Whether non-empty `text` is not a well-formed value of `kind`.
pub fn malformed(kind: TextKind, text: &str) -> bool {
    let text = text.trim();
    if text.is_empty() {
        return false;
    }
    match kind {
        TextKind::Email => !is_email(text),
        TextKind::Url => !is_url(text),
        TextKind::Number => text.replace(',', ".").parse::<f64>().is_err(),
        _ => false,
    }
}

fn is_email(text: &str) -> bool {
    let Some((local, domain)) = text.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !domain.contains('@')
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && !text.contains(char::is_whitespace)
}

fn is_url(text: &str) -> bool {
    if text.contains(char::is_whitespace) {
        return false;
    }
    match text.split_once("://") {
        Some((scheme, rest)) => {
            !scheme.is_empty()
                && scheme
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
                && !rest.is_empty()
        }
        None => {
            let host = text.split('/').next().unwrap_or("");
            host.contains('.') && !host.starts_with('.') && !host.ends_with('.')
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emoji_sequences_are_measured_whole() {
        let family = "a👩\u{200D}👩\u{200D}👧";
        assert_eq!(emoji_before(family, family.len()), family.len() - 1);
        let flag = "🇩🇪";
        assert_eq!(emoji_before(flag, flag.len()), flag.len());
        assert_eq!(emoji_before("ab", 2), 0);
        assert_eq!(emoji_before("🎉", 4), 0, "one code point needs no help");
        assert_eq!(
            emoji_before("e\u{301}", 3),
            0,
            "combining marks are not emoji"
        );
    }

    #[test]
    fn steps_cross_whole_graphemes() {
        let text = "a👍🏽b";
        assert_eq!(step(text, 1, true), 9);
        assert_eq!(step(text, 9, false), 1);
        assert_eq!(step(text, text.len(), true), text.len());
        assert_eq!(step(text, 0, false), 0);
    }

    #[test]
    fn direction_follows_the_first_strong_character() {
        assert!(right_to_left("١٢ حفظ note"));
        assert!(!right_to_left("note حفظ"));
        assert!(!right_to_left(""));
    }

    #[test]
    fn values_are_checked_by_kind() {
        assert!(!malformed(TextKind::Email, "ada@example.org"));
        assert!(malformed(TextKind::Email, "ada@example"));
        assert!(malformed(TextKind::Email, "ada example@x.org"));
        assert!(!malformed(TextKind::Url, "https://example.org/a"));
        assert!(!malformed(TextKind::Url, "example.org"));
        assert!(malformed(TextKind::Url, "not a url"));
        assert!(!malformed(TextKind::Number, "3,5"));
        assert!(malformed(TextKind::Number, "3 apples"));
        assert!(
            !malformed(TextKind::Email, " "),
            "empty is checked by required"
        );
        assert!(!malformed(TextKind::Text, "anything"));
    }
}
