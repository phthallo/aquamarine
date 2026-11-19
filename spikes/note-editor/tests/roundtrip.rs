use std::path::Path;

use note_editor_spike::blocks::{self, Kind};
use note_editor_spike::editor::Editor;

fn corpus() -> Vec<(String, String)> {
    let mut out = Vec::new();
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/corpus");
    for name in ["obsidian.md", "edge.md"] {
        let text = std::fs::read_to_string(dir.join(name)).unwrap();
        out.push((format!("{name} crlf"), text.replace('\n', "\r\n")));
        out.push((format!("{name} no final newline"), text.trim_end().to_string()));
        out.push((name.to_string(), text));
    }
    // Real notes from the repository's docs, for variety.
    let docs = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs");
    let mut stack = vec![docs];
    while let Some(d) = stack.pop() {
        for entry in std::fs::read_dir(d).unwrap().flatten() {
            let p = entry.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.extension().is_some_and(|e| e == "md") {
                out.push((p.display().to_string(), std::fs::read_to_string(&p).unwrap()));
            }
        }
    }
    out.push(("empty".into(), String::new()));
    out.push(("blank".into(), "\n\n  \n".into()));
    out
}

fn is_blank(s: &str) -> bool {
    s.chars().all(char::is_whitespace)
}

#[test]
fn blocks_cover_the_text_exactly() {
    for (name, text) in corpus() {
        let bs = blocks::parse(&text);
        let mut pos = bs.first().map_or(text.len(), |b| b.start);
        assert!(is_blank(&text[..pos]), "{name}: text before the first block");
        let mut rebuilt = text[..pos].to_string();
        for b in &bs {
            assert_eq!(b.start, pos, "{name}: gap or overlap at {pos}");
            assert!(b.start < b.end && b.end <= b.sep_end, "{name}: bad block {b:?}");
            assert!(is_blank(&text[b.end..b.sep_end]), "{name}: separator holds text: {:?}", &text[b.end..b.sep_end]);
            rebuilt.push_str(&text[b.start..b.sep_end]);
            pos = b.sep_end;
        }
        assert_eq!(pos, text.len(), "{name}: blocks end early");
        assert_eq!(rebuilt, text, "{name}");
    }
}

#[test]
fn corpus_blocks_have_the_expected_kinds() {
    let text = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/corpus/obsidian.md")).unwrap();
    let got: Vec<(Kind, usize, String)> =
        blocks::parse(&text).iter().map(|b| (b.kind, b.depth, text[b.start..b.end].lines().next().unwrap().to_string())).collect();
    let want: Vec<(Kind, usize, &str)> = vec![
        (Kind::Frontmatter, 0, "---"),
        (Kind::Heading(1), 0, "# Heading one"),
        (Kind::Paragraph, 0, "A paragraph with a [[Wiki page]] link, an aliased [[target page|shown label]],"),
        (Kind::Heading(2), 0, "Setext heading"),
        (Kind::Comment, 0, "%%"),
        (Kind::Bullet, 0, "- first item"),
        (Kind::Bullet, 0, "- second item with `code`"),
        (Kind::Bullet, 1, "  - nested item"),
        (Kind::Bullet, 2, "    - deeper item"),
        (Kind::Bullet, 1, "  - nested again"),
        (Kind::Task(false), 0, "- [ ] open task"),
        (Kind::Task(true), 0, "- [x] done task"),
        (Kind::Ordered, 0, "1. one"),
        (Kind::Ordered, 0, "2. two"),
        (Kind::Ordered, 1, "   1. two point one"),
        (Kind::Ordered, 0, "3. three"),
        (Kind::Quote, 0, "> A quote with **bold**"),
        (Kind::Callout, 0, "> [!note] A callout"),
        (Kind::Table, 0, "| Column A | Column B |"),
        (Kind::Code, 0, "```rust"),
        (Kind::Code, 0, "    indented code block"),
        (Kind::Rule, 0, "---"),
        (Kind::Html, 0, "<div class=\"raw\">"),
        (Kind::Paragraph, 0, "Text with a footnote[^1] and trailing spaces for a hard break  "),
        (Kind::Footnote, 0, "[^1]: The footnote."),
    ];
    let got_ref: Vec<(Kind, usize, &str)> = got.iter().map(|(k, d, s)| (*k, *d, s.as_str())).collect();
    assert_eq!(got_ref, want);
}

#[test]
fn display_text_for_styled_blocks() {
    let text = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/corpus/obsidian.md")).unwrap();
    let bs = blocks::parse(&text);
    let para = &bs[2].display;
    assert!(para.contains("[Wiki page](<wiki:Wiki page>)"), "{para}");
    assert!(para.contains("[shown label](<wiki:target page>)"), "{para}");
    assert!(para.contains("<font color=\"#b45309\">important highlight</font>"), "{para}");
    assert!(!para.contains("hidden comment"), "{para}");
    assert!(para.contains("**bold**") && para.contains("*italic*") && para.contains("~~strike~~") && para.contains("`code`"));
    // Every styled block's display text is accepted by Slint's StyledText.
    for (name, text) in corpus() {
        for b in blocks::parse(&text) {
            if !b.kind.is_raw() {
                assert!(slint::StyledText::from_markdown(&b.display).is_ok(), "{name}: StyledText rejects {:?}", b.display);
            }
        }
    }
}

/// Edits each joinable block in turn through the editor and checks that
/// every other byte of the note is unchanged and the other blocks keep
/// their kinds.
#[test]
fn editing_one_block_leaves_the_rest_byte_identical() {
    for (name, text) in corpus() {
        let before = blocks::parse(&text);
        for (i, b) in before.iter().enumerate() {
            if !b.kind.joinable() {
                continue;
            }
            let mut e = Editor::new(&text);
            let src = &text[b.start..b.end];
            let p = blocks::prefix_len(b.kind, src);
            let new = format!("{}edited {}", &src[..p], &src[p..]);
            e.edited(i, &new, p + 7);
            let want = format!("{}edited {}", &text[..b.start + p], &text[b.start + p..]);
            assert_eq!(e.text(), want, "{name}: block {i}");
            let after = blocks::parse(e.text());
            assert_eq!(after.len(), before.len(), "{name}: block {i} changed the block count");
            for (j, (x, y)) in before.iter().zip(&after).enumerate() {
                if j != i {
                    assert_eq!(x.kind, y.kind, "{name}: editing block {i} changed block {j}");
                    assert_eq!(&text[x.start..x.sep_end], &e.text()[y.start..y.sep_end], "{name}: block {j} bytes");
                }
            }
        }
    }
}

/// A measurement, not a check: run with `--ignored --nocapture`.
#[test]
#[ignore]
fn parse_speed_on_a_large_note() {
    let one = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/corpus/obsidian.md")).unwrap();
    let body = one.split_once("\n---\n").unwrap().1;
    let big = body.repeat(200_000 / body.len() + 1);
    let t = std::time::Instant::now();
    let n = blocks::parse(&big).len();
    let took = t.elapsed();
    println!("parse of {} bytes into {n} blocks: {took:?} (debug build)", big.len());
}
