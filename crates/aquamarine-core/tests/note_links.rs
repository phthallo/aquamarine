//! Markdown links to notes' files: reading them, writing them from
//! wikilinks, and publishing them as wikilinks are published.
#![cfg(feature = "dates")]

use aquamarine_core::markdown::publish::{self, Target};
use aquamarine_core::markdown::{
    WikiLink, day_label, note_link, note_path_title, wikilinks_to_markdown,
};

#[test]
fn a_relative_link_to_an_md_file_names_a_note() {
    // (address, the note's name)
    for (href, name) in [
        ("Trip.md", Some("Trip")),
        ("Trip%20plan.md", Some("Trip plan")),
        ("Projects/Japan/Trip%20plan.md", Some("Trip plan")),
        ("../Trip.MD", Some("Trip")),
        ("Trip%20plan.md#Day%201", Some("Trip plan")),
        ("Report%20(2).md", Some("Report (2)")),
        ("Caf%C3%A9.md", Some("Café")),
        ("Q4-%20plan.md", Some("Q4- plan")),
        ("https://example.com/Trip.md", None),
        ("/Trip.md", None),
        ("#Trip.md", None),
        ("Trip.png", None),
        (".md", None),
        ("Broken%2.md", None),
        ("mailto:a@b.md", None),
    ] {
        assert_eq!(note_path_title(href).as_deref(), name, "{href}");
    }
}

#[test]
fn a_written_link_reads_back_as_its_note() {
    // (text, folders, title, written)
    for (text, folders, title, written) in [
        ("Trip", &[][..], "Trip", "[Trip](Trip.md)"),
        (
            "the plan",
            &["Projects", "Japan 2026"][..],
            "Trip plan",
            "[the plan](Projects/Japan%202026/Trip%20plan.md)",
        ),
        (
            "Report (2)",
            &[][..],
            "Report (2)",
            "[Report (2)](Report%20%282%29.md)",
        ),
        ("50% off", &[][..], "50% off", "[50% off](50%25%20off.md)"),
        ("a [b]", &[][..], "C#", "[a \\[b\\]](C%23.md)"),
        ("x|y", &[][..], "Day", "[x\\|y](Day.md)"),
    ] {
        assert_eq!(note_link(text, folders, title), written, "{title}");
        let href = &written[written.rfind("](").unwrap() + 2..written.len() - 1];
        assert_eq!(note_path_title(href).as_deref(), Some(title), "{written}");
    }
    // The file name drops characters a path cannot hold, so the link names
    // the note by its file.
    assert_eq!(
        note_link("Q4: plan", &[], "Q4: plan"),
        "[Q4: plan](Q4-%20plan.md)"
    );
}

#[test]
fn wikilinks_become_markdown_links_and_everything_else_stays() {
    let folders = |title: &str| match title {
        "Trip plan" => Some(vec!["Projects".to_string()]),
        _ => None,
    };
    // (written by the model, saved)
    for (source, saved) in [
        (
            "See [[Trip plan]].",
            "See [Trip plan](Projects/Trip%20plan.md).",
        ),
        (
            "See [[Trip plan|the plan]].",
            "See [the plan](Projects/Trip%20plan.md).",
        ),
        (
            "On [[2026-11-21|21 November]].",
            "On [21 November](2026-11-21.md).",
        ),
        (
            "| a | [[Trip plan\\|plan]] |",
            "| a | [plan](Projects/Trip%20plan.md) |",
        ),
        ("[[Someday]]", "[Someday](Someday.md)"),
        ("`[[Trip plan]]`", "`[[Trip plan]]`"),
        (
            "![[photo.png]] [[report.pdf]]",
            "![[photo.png]] [[report.pdf]]",
        ),
        ("[[Trip plan#Day 1]]", "[[Trip plan#Day 1]]"),
        (
            "---\nup: [[Trip plan]]\n---\nBody",
            "---\nup: [[Trip plan]]\n---\nBody",
        ),
        ("%%[[Trip plan]]%%", "%%[[Trip plan]]%%"),
    ] {
        assert_eq!(
            wikilinks_to_markdown(source, folders, |_| false),
            saved,
            "{source:?}"
        );
    }
    let kept = "Mine: [[Trip plan]]";
    let sent = format!("{kept}\nNew: [[Trip plan]]");
    assert_eq!(
        wikilinks_to_markdown(&sent, folders, |line| line == kept),
        format!("{kept}\nNew: [Trip plan](Projects/Trip%20plan.md)")
    );
}

#[test]
fn a_published_markdown_link_goes_to_the_published_note_or_shows_its_text() {
    let source = "See [the plan](Secret%20plan.md), [open](Folder/Open%20notes.md), \
                  [gone](Missing.md) and ![pic](Secret%20plan.md).\n\n`[code](Secret%20plan.md)`\n";
    let resolve = |l: &WikiLink| match l.title.as_str() {
        "Open notes" => Target::Note {
            href: Some("/p/open-notes".into()),
        },
        "Secret plan" => Target::Note { href: None },
        _ => Target::Missing,
    };
    let html = publish::render(&publish::snapshot(source), resolve);
    assert!(
        html.contains("<a href=\"/p/open-notes\">open</a>"),
        "{html}"
    );
    assert!(
        html.contains("<span class=\"link-off\">the plan</span>"),
        "{html}"
    );
    assert!(
        html.contains("<span class=\"link-off\">gone</span>"),
        "{html}"
    );
    assert!(!html.contains("Missing.md"), "{html}");
    // `![text](Note.md)` embeds the note, which is not shared.
    assert!(html.contains("Embedded page not shared"), "{html}");
    // Only the code publishing keeps holds the name as typed; a code span
    // is not kept, so the link there is muted too.
    assert!(!html.contains("Secret%20plan"), "{html}");
    let checked: Vec<String> = publish::checked_links(source)
        .into_iter()
        .map(|l| l.title)
        .collect();
    // Publishing keeps no code spans, so the one in the code span counts.
    assert_eq!(
        checked,
        [
            "Secret plan",
            "Open notes",
            "Missing",
            "Secret plan",
            "Secret plan"
        ]
    );
}

#[test]
fn a_published_link_to_a_daily_note_shows_the_day_in_the_owners_format() {
    let source = "On [[2026-11-21]], [[2026-11-22|the day after]] and [2026-11-23](2026-11-23.md).";
    let resolve = |_: &WikiLink| Target::Note {
        href: Some("/p/day".into()),
    };
    let view = publish::view_dated(&publish::snapshot(source), resolve, Some("month_day"));
    assert_eq!(
        view,
        "On [Nov 21 2026](/p/day), [the day after](/p/day) and [Nov 23 2026](/p/day)."
    );
    // (format, label)
    for (format, label) in [
        ("day_month", "21 Nov 2026"),
        ("month_day", "Nov 21 2026"),
        ("dmy", "21/11/2026"),
        ("mdy", "11/21/2026"),
        ("iso", "2026-11-21"),
    ] {
        assert_eq!(
            day_label("2026-11-21", format).as_deref(),
            Some(label),
            "{format}"
        );
    }
    assert_eq!(day_label("2026-02-30", "dmy"), None);
    assert_eq!(day_label("Trip plan", "dmy"), None);
}
