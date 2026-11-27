//! The Markdown parser against the implementations it replaces. The
//! fixtures in `markdown/` were written by `make_client_fixtures.mjs` (the
//! client's `markdown.ts`) and `make_publication_fixtures.rb` (the server's
//! `publication.rb`) from `markdown/corpus.json`.

use std::collections::BTreeMap;

use aquamarine_core::markdown::publish::{self, Target};
use aquamarine_core::markdown::{
    Link, LinkView, RenameError, RenderOptions, WikiLink, parse, rename_links, render_html,
};
use proptest::prelude::*;
use serde_json::Value;

struct Case {
    name: String,
    source: String,
    client: Value,
    server: Value,
}

fn cases() -> Vec<Case> {
    let list = |json: &str| -> Vec<Value> {
        serde_json::from_str::<Value>(json)
            .unwrap()
            .as_array()
            .unwrap()
            .clone()
    };
    let corpus = list(include_str!("markdown/corpus.json"));
    let client = list(include_str!("markdown/client.json"));
    let server = list(include_str!("markdown/publication.json"));
    assert_eq!(
        (corpus.len(), client.len()),
        (server.len(), server.len()),
        "fixtures are out of date"
    );
    corpus
        .into_iter()
        .zip(client)
        .zip(server)
        .map(|((c, client), server)| {
            assert_eq!(
                (&c["name"], &c["name"]),
                (&client["name"], &server["name"]),
                "fixtures are out of date"
            );
            Case {
                name: c["name"].as_str().unwrap().into(),
                source: c["source"].as_str().unwrap().into(),
                client,
                server,
            }
        })
        .collect()
}

// Same rules as `fake_page` and `fake_href` in make_publication_fixtures.rb.
fn resolve(link: &WikiLink) -> Target {
    let key = link.key();
    if key.contains("missing") || key.contains("nowhere") {
        return Target::Missing;
    }
    let href = key.starts_with("pub").then(|| {
        let mut slug = String::new();
        for c in key.chars() {
            if c.is_ascii_lowercase() || c.is_ascii_digit() {
                slug.push(c);
            } else if !slug.ends_with('-') {
                slug.push('-');
            }
        }
        format!("/p/{slug}")
    });
    Target::Note { href }
}

// Same rule as `exists` in make_client_fixtures.mjs.
fn exists(link: &WikiLink) -> LinkView {
    LinkView::Wiki {
        missing: link.title.to_lowercase().contains("missing"),
    }
}

/// Whitespace next to tags and the XHTML slash are layout, not content.
fn normalize(html: &str) -> String {
    html.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace(" />", ">")
        .replace("> ", ">")
        .replace(" <", "<")
}

/// Names of the cases where `differs` holds.
fn differing(differs: impl Fn(&Case) -> bool) -> Vec<String> {
    cases()
        .iter()
        .filter(|c| differs(c))
        .map(|c| c.name.clone())
        .collect()
}

#[test]
fn snapshot_matches_the_server_everywhere() {
    for case in cases() {
        assert_eq!(
            publish::snapshot(&case.source),
            case.server["snapshot"].as_str().unwrap(),
            "{}",
            case.name
        );
    }
}

#[test]
fn view_matches_the_server_except_for_escaped_link_text() {
    // The server writes link text as it is; the view escapes `[`, `]`, `\`,
    // `%` and `` ` `` in muted spans and `%`, `` ` `` and `<` in link text, so
    // the text cannot open a comment, code span or wikilink when rendered.
    let differ = differing(|c| {
        publish::view(&publish::snapshot(&c.source), resolve) != c.server["view"].as_str().unwrap()
    });
    assert_eq!(
        differ,
        [
            "bracket in title",
            "publishing test links",
            "references",
            "alias with markup"
        ]
    );
}

#[test]
fn rendered_html_matches_the_client_except_where_documented() {
    let differ = differing(|c| {
        normalize(&render_html(&c.source, &RenderOptions { link: &exists }))
            != normalize(c.client["html"].as_str().unwrap())
    });
    let expected: [(&str, &str); 30] = [
        // The client rewrites wikilinks and highlights inside code.
        ("wikilink in code span", "client links in code"),
        ("wikilink in fence", "client links in code"),
        ("fence after paragraph", "client links in code"),
        ("indented code", "client links in code"),
        ("highlight in code", "client highlights in code"),
        // The client reads a wikilink one line at a time; the server spans lines.
        ("wikilink across lines", "multi-line link"),
        ("wikilink across paragraphs", "multi-line link"),
        // The editor's pattern, not the server's, decides the client's title.
        ("bracket in title", "client pattern"),
        // The server matches `[[` after a backslash; the backslash stays text.
        ("escaped brackets", "escaped link"),
        // The client shows comments; they are always dropped here.
        ("nested list and quote", "client comments"),
        ("wikilink running into code", "client comments"),
        ("inline comments", "client comments"),
        ("block comment", "client comments"),
        ("unclosed comment", "client comments"),
        ("comment in code span", "client comments"),
        ("comment across fence", "client comments"),
        ("comments in list and quote", "client comments"),
        ("escaped percent", "client comments"),
        ("unclosed HTML comment", "client comments"),
        ("publishing test comments", "client comments"),
        ("frontmatter", "client comments"),
        ("comment in frontmatter", "client comments"),
        ("nested ordered list", "client comments"),
        ("unbalanced backticks", "client comments"),
        ("fence in quote", "client comments"),
        ("CRLF", "client comments"),
        // The client sanitizes raw HTML and keeps it; here it is text.
        ("HTML block over blank lines", "raw HTML"),
        ("script", "raw HTML"),
        ("alias with markup", "raw HTML"),
        // A callout without a title is titled by its kind, its body kept.
        ("callouts", "untitled callout"),
    ];
    let mut expected: Vec<&str> = expected.iter().map(|(name, _)| *name).collect();
    let mut differ: Vec<&str> = differ.iter().map(String::as_str).collect();
    expected.sort_unstable();
    differ.sort_unstable();
    assert_eq!(differ, expected);
}

#[test]
fn link_targets_match_the_client_except_in_code_and_frontmatter() {
    let differ = differing(|c| {
        let targets: Vec<Value> = parse(&c.source)
            .link_targets()
            .into_iter()
            .map(Value::from)
            .collect();
        Value::from(targets) != c.client["linkTargets"]
    });
    // Links in code, or running into it, are not links here. Links in
    // frontmatter are, as in the client's `derivedFields` and the server's
    // `Page::WIKILINK`.
    assert_eq!(
        differ,
        [
            "wikilink in code span",
            "wikilink in fence",
            "fence after paragraph",
            "indented code",
            "wikilink running into code",
            "frontmatter"
        ]
    );
}

#[test]
fn properties_match_the_client() {
    for case in cases() {
        let mine: BTreeMap<String, String> = parse(&case.source)
            .frontmatter()
            .map(|f| f.properties.iter().cloned().collect())
            .unwrap_or_default();
        let client: BTreeMap<String, String> =
            serde_json::from_value(case.client["properties"].clone()).unwrap();
        assert_eq!(mine, client, "{}", case.name);
    }
}

#[test]
fn wikilinks_carry_their_parts() {
    let source = "x [[Trip to Lisbon#Day 1|the trip]] ![[ Packing list ]] [[A|]]";
    let doc = parse(source);
    let links: Vec<_> = doc
        .wikilinks()
        .iter()
        .map(|l| {
            (
                &source[l.range.clone()],
                l.embed,
                l.title.as_str(),
                &source[l.title_range.clone()],
                l.heading.as_deref(),
                l.alias.as_deref(),
                l.text(),
            )
        })
        .collect();
    assert_eq!(
        links,
        [
            (
                "[[Trip to Lisbon#Day 1|the trip]]",
                false,
                "Trip to Lisbon",
                "Trip to Lisbon",
                Some("Day 1"),
                Some("the trip"),
                "the trip"
            ),
            (
                "![[ Packing list ]]",
                true,
                "Packing list",
                "Packing list",
                None,
                None,
                "Packing list"
            ),
            ("[[A|]]", false, "A", "A", None, Some(""), "A"),
        ]
    );
}

#[test]
fn outgoing_links_list_wikilinks_and_markdown_links_in_order() {
    let doc = parse(
        "[site](https://example.com) [[Note]] ![img](/a.png \"t\") %%[[Hidden]] [x](/h)%% `[[Code]]`",
    );
    let links: Vec<String> = doc
        .outgoing_links()
        .into_iter()
        .map(|l| match l {
            Link::Wiki(w) => format!("wiki {}", w.title),
            Link::Markdown(m) => format!(
                "{} {} {}",
                if m.image { "image" } else { "link" },
                m.url,
                m.title
            ),
        })
        .collect();
    assert_eq!(
        links,
        ["link https://example.com ", "wiki Note", "image /a.png t"]
    );
}

#[test]
fn parse_reports_code_comments_and_highlights() {
    let source = "---\nk: v\n---\na %%c%% `%%d%%` ==hi== `==no==`\n<!-- e";
    let doc = parse(source);
    let texts = |ranges: &[std::ops::Range<usize>]| {
        ranges
            .iter()
            .map(|r| source[r.clone()].to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(doc.body(), "a %%c%% `%%d%%` ==hi== `==no==`\n<!-- e");
    assert_eq!(doc.frontmatter().unwrap().raw, "---\nk: v\n---\n");
    assert_eq!(doc.frontmatter().unwrap().get("k"), Some("v"));
    assert_eq!(texts(doc.code()), ["`%%d%%`", "`==no==`"]);
    assert_eq!(texts(doc.comments()), ["%%c%%", "<!-- e"]);
    assert_eq!(texts(doc.highlights()), ["==hi=="]);
}

#[test]
fn renders_links_callouts_highlights_and_tasks_as_the_client_did() {
    let html = render_html(
        "See [[Other Page|that one]] and [[Gone]].\n\n> [!warning] Mind the gap\n> Stay back\n\n==hot== text\n\n- [x] done\n- [ ] todo",
        &RenderOptions {
            link: &|l| LinkView::Wiki {
                missing: l.title != "Other Page",
            },
        },
    );
    for part in [
        r#"class="wikilink" data-wiki="Other Page">that one</a>"#,
        r#"class="wikilink missing" data-wiki="Gone">Gone</a>"#,
        r#"<div class="callout" data-callout="warning"><p class="callout-title">Mind the gap</p>"#,
        "Stay back",
        "<mark>hot</mark>",
        r#"<li class="todo"><input type="checkbox" disabled="" checked=""> done</li>"#,
        r#"<li class="todo"><input type="checkbox" disabled=""> todo</li>"#,
    ] {
        assert!(html.contains(part), "{part} missing from {html}");
    }
}

#[test]
fn column_layouts_render_as_the_client_renders_them() {
    let list = |json: &str| serde_json::from_str::<Vec<Value>>(json).unwrap();
    let corpus = list(include_str!("markdown/columns_corpus.json"));
    let client = list(include_str!("markdown/columns_client.json"));
    assert_eq!(corpus.len(), client.len(), "fixtures are out of date");
    for (case, client) in corpus.iter().zip(&client) {
        assert_eq!(case["name"], client["name"], "fixtures are out of date");
        let html = render_html(
            case["source"].as_str().unwrap(),
            &RenderOptions { link: &exists },
        );
        assert_eq!(
            normalize(&html),
            normalize(client["html"].as_str().unwrap()),
            "{}",
            case["name"]
        );
    }
}

#[test]
fn a_layout_that_is_not_closed_renders_as_its_blocks() {
    let html = render_html(
        "%% col-start %%\n%% col-break:40 %%\nleft\n\n%% col-break %%\nright",
        &RenderOptions::default(),
    );
    assert_eq!(normalize(&html), "<p>left</p><p>right</p>");
}

#[test]
fn a_note_drawn_without_its_layouts_keeps_marker_lines_in_fenced_code() {
    // A layout in an HTML comment cannot be drawn, so none of the note's are.
    let html = render_html(
        "<!--\n%% col-start %%\n%% col-break %%\nleft\n%% col-end %%\n-->\n\n%% col-break %%\n\n```\n%% col-break %%\n```",
        &RenderOptions::default(),
    );
    assert!(!html.contains("note-column"), "{html}");
    assert!(!html.contains("<p>"), "{html}");
    assert!(html.contains("<code>%% col-break %%\n</code>"), "{html}");
}

#[test]
fn a_note_cannot_write_a_layout_without_markers() {
    let html = render_html(
        "\u{e000}columns\u{e000}\n\n\u{e000}first 50\u{e000}\n\ntext\n\n\u{e000}end\u{e000}",
        &RenderOptions::default(),
    );
    assert!(!html.contains("<div"), "{html}");
    assert!(html.contains("text"), "{html}");

    // Character references for the bracketing character, with a real layout
    // hidden in a comment so that the number of marks still matches.
    let hidden = "<!--\n%% col-start %%\n%% col-break %%\nleft\n%% col-end %%\n-->";
    let forged = "&#xE000;end&#xE000;\n\n&#57344;end&#57344;\n\n&#xe000;end&#xe000;";
    for source in [
        forged.to_string(),
        format!("{hidden}\n\n{forged}"),
        format!("%% col-start %%\n%% col-break %%\nleft\n%% col-end %%\n\n{forged}"),
    ] {
        let html = render_html(&source, &RenderOptions::default());
        assert_eq!(
            html.matches("<div").count(),
            html.matches("</div>").count(),
            "{html}"
        );
    }
}

#[test]
fn published_pages_keep_layouts_and_drop_what_else_a_marker_says() {
    let source = "%% hidden %%\n%% col-start:SECRET words %%\nHEAD not shown\n\n```\nHEAD code\n```\n%% col-break:40,SECRET %%\nleft %% gone %%\n%% col-break: w:60 %%\nright\n%% col-end %%\n%% col-break:STRAY %%\n";
    let snapshot = publish::snapshot(source);
    assert_eq!(
        snapshot,
        "\n%% col-start: %%\n%% col-break:40, %%\nleft \n%% col-break: w:60 %%\nright\n%% col-end %%\n%% col-break: %%\n"
    );
    assert_eq!(
        publish::without_column_markers(&snapshot),
        "\nleft \nright\n"
    );
    let html = publish::render(&snapshot, |_| Target::Missing);
    assert_eq!(
        normalize(&html),
        normalize(
            r#"<div class="note-columns"><div class="note-column" data-width="40"><p>left</p></div><div class="note-column" data-width="60"><p>right</p></div></div>"#
        )
    );
}

#[test]
fn render_leaves_out_frontmatter_scripts_and_unsafe_urls() {
    let html = render_html(
        "---\ntags: [a]\n---\n# Title\n<script>alert(1)</script>\n\n[x](javascript:alert(1)) <b>ok</b> <i onclick=\"x\">",
        &RenderOptions::default(),
    );
    assert!(html.starts_with("<h1>Title</h1>"), "{html}");
    assert!(
        !html.contains("<script") && !html.contains("javascript:") && !html.contains("<i "),
        "{html}"
    );
    assert!(html.contains("<b>ok</b>"), "{html}");

    for (markdown, kept) in [
        ("[Zq](https://example.org/x)", true),
        ("[Zq](HTTP://example.org)", true),
        ("[Zq](mailto:kim@example.org)", true),
        ("[Zq](/p/beans#top)", true),
        ("[Zq](notes/a:b)", true),
        ("![Zq](data:image/png;base64,iVBO)", true),
        ("[Zq](<java\tscript:alert(1)>)", false),
        ("[Zq](&#106;avascript:alert(1))", false),
        ("[Zq](<\u{1}vbscript:x>)", false),
        ("[Zq](ftp://example.org)", false),
        ("[Zq](data:image/png;base64,iVBO)", false),
        ("![Zq](data:image/svg+xml,%3Csvg%3E)", false),
        ("![Zq](javascript:alert(1))", false),
    ] {
        let html = render_html(markdown, &RenderOptions::default());
        let linked = html.contains("<a ") || html.contains("<img ");
        assert_eq!(linked, kept, "{markdown} gave {html}");
        assert!(html.contains("Zq"), "{markdown} lost its text: {html}");
    }
}

#[test]
fn references_render_as_reference_links() {
    let html = render_html(
        "[@Anna](aquamarine:people/rec-42)",
        &RenderOptions::default(),
    );
    assert_eq!(
        html,
        "<p><a href=\"#\" class=\"ref\" data-ref=\"people/rec-42\">@Anna</a></p>\n"
    );
}

// From test/integration/publishing_test.rb.
/// A published page is rendered for every visitor, so link openers with no
/// closer must not each be read to the end of the text.
#[test]
fn openers_without_a_closer_are_read_once() {
    for opener in ["[[a", "[a", "![[a|"] {
        let source = opener.repeat(60_000);
        let started = std::time::Instant::now();
        assert!(parse(&source).wikilinks().is_empty());
        assert_eq!(publish::view(&publish::snapshot(&source), resolve), source);
        let took = started.elapsed();
        eprintln!("{opener:?} x 60000: {took:?}");
        assert!(took.as_secs() < 5, "{opener:?} took {took:?}");
    }
    let titles = |source: &str| -> Vec<String> {
        let doc = parse(source);
        doc.wikilinks().iter().map(|l| l.title.clone()).collect()
    };
    assert_eq!(titles("[[a]x [[b] [[c]] ![[d|"), ["c"]);
    assert_eq!(titles("[[|x [[b]]"), ["b"]);
    assert_eq!(titles("[[a|x [[b]]"), ["a"]);
    assert_eq!(titles("[[a [[b `x]]` [[c]] [[d `y` e]]"), ["c", "d `y` e"]);
}

#[test]
fn published_pages_leave_out_comments_and_keep_fenced_code() {
    let source = "Kept %%hidden one%% text <!-- hidden two -->\n\n```\n%%fenced%% stays\n```\n\nPress ` to open it\n\n%%hidden four%% and [[Secret plan|the plan]]\n\nthen \\``code` %%hidden five%% ` and\n- a `b\n- %%hidden six%% `\n# title `\n%%hidden seven%% `\n    `x\n%%hidden eight%% [[Secret plan|alias]] `\n```\n%%hidden nine%% after a paragraph\n```\n\nTail %%hidden three\nto the end\n";
    let snapshot = publish::snapshot(source);
    let html = publish::render(&snapshot, |_| Target::Note { href: None });
    for word in [
        "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    ] {
        assert!(
            !html.contains(&format!("hidden {word}")),
            "hidden {word} in {html}"
        );
    }
    assert!(
        !html.contains("Secret plan") && !html.contains("to the end"),
        "{html}"
    );
    assert!(
        html.contains("%%fenced%% stays") && html.contains("Kept") && html.contains("Tail"),
        "{html}"
    );
}

#[test]
fn a_wikilink_that_runs_into_code_is_text() {
    let source = "[[\n\n```%%]]";
    assert!(parse(source).wikilinks().is_empty());
    assert_eq!(publish::view(&publish::snapshot(source), resolve), source);
    let html = publish::render(&publish::snapshot(source), resolve);
    assert!(html.starts_with("<p>[[</p>\n<pre>"), "{html}");
    assert!(!html.contains("link-off"), "{html}");
}

#[test]
fn a_comment_the_app_hides_is_not_published() {
    // Publishing does not keep code spans, so the `%%` in one pairs with the
    // next `%%` and `secret` falls between two comments.
    let html = publish::render(&publish::snapshot("`%%` a %%secret%%"), |_| Target::Missing);
    assert!(!html.contains("secret"), "{html}");
}

#[test]
fn an_html_block_over_blank_lines_turns_off_kept_code() {
    let snapshot =
        publish::snapshot("<pre>\n\n```\n%%hidden%% [[Secret plan|alias]]\n```\n</pre>\n");
    let html = publish::render(&snapshot, |_| Target::Note { href: None });
    assert!(
        !html.contains("hidden") && !html.contains("Secret plan"),
        "{html}"
    );
}

#[test]
fn private_titles_never_reach_the_visitor() {
    let source = "See [[Secret plan|the plan]] and [[Open notes]] with [@Anna \\[A\\]](aquamarine:people/rec-42).\n\n![[Secret plan]]\n\n![[photo.png]]\n\n![[report.pdf]]\n";
    let resolve = |l: &WikiLink| match l.title.as_str() {
        "Open notes" => Target::Note {
            href: Some("/p/open-notes".into()),
        },
        "Secret plan" => Target::Note { href: None },
        _ => Target::Missing,
    };
    let view = publish::view(&publish::snapshot(source), resolve);
    assert!(view.contains("[Open notes](/p/open-notes)"), "{view}");
    assert!(
        view.contains(r#"<span class="link-off">the plan</span>"#),
        "{view}"
    );
    for part in [
        "Embedded page not shared",
        "Image not available",
        "File not available",
    ] {
        assert!(view.contains(part), "{part} missing from {view}");
    }
    let html = publish::render(&publish::snapshot(source), resolve);
    assert!(
        html.contains(r#"<span class="link-off">@Anna [A]</span>"#),
        "{html}"
    );
    assert!(
        !html.contains("rec-42") && !html.contains("Secret plan"),
        "{html}"
    );
}

#[test]
fn rename_rewrites_links_by_title() {
    let source = "[[Old]] [[old#Part|alias]] ![[ OLD ]] [[Older]] `[[Old]]` %%[[Old]]%%";
    assert_eq!(
        rename_links(source, "old", "New name").unwrap().as_deref(),
        Some(
            "[[New name]] [[New name#Part|alias]] ![[ New name ]] [[Older]] `[[Old]]` %%[[Old]]%%"
        )
    );
    assert_eq!(rename_links("[[Other]]", "Old", "New"), Ok(None));
    for bad in ["", "  ", "a]b", "a|b", "a#b"] {
        assert_eq!(
            rename_links(source, "Old", bad),
            Err(RenameError::NotLinkable),
            "{bad:?}"
        );
    }
}

/// Text built from pieces of Markdown syntax, so random inputs hit the
/// cases where code, comments and links overlap. A `|` is only part of the
/// private links: anywhere else it can turn the text after it, private
/// link included, into an alias the writer chose to show.
fn note() -> impl Strategy<Value = String> {
    let pieces = prop::sample::select(vec![
        "a",
        " ",
        "\n",
        "\n\n",
        "    ",
        "> ",
        "- ",
        "1. ",
        "# ",
        "`",
        "``",
        "```",
        "~~~",
        "%%",
        "<!--",
        "-->",
        "[[",
        "]]",
        "#",
        "!",
        "[",
        "]",
        "(",
        ")",
        "\\",
        "==",
        "*",
        "<pre>",
        "<b>",
        "---\n",
        "é",
        "日",
        "[[Private plan|alias]]",
        "![[Private plan|alias]]",
        "[@x](aquamarine:people/r-1)",
        "\u{F0000}\u{100000}",
        "S",
    ]);
    // Each `S` becomes a word found nowhere else in the note.
    prop::collection::vec(pieces, 0..40).prop_map(|p| {
        p.iter()
            .enumerate()
            .map(|(i, s)| {
                if *s == "S" {
                    format!("S{i}Z")
                } else {
                    s.to_string()
                }
            })
            .collect()
    })
}

/// `html` without the code blocks fenced code renders to.
fn outside_pre(html: &str) -> String {
    let mut out = String::new();
    let mut rest = html;
    while let Some(at) = rest.find("<pre>") {
        out.push_str(&rest[..at]);
        rest = rest[at..]
            .find("</pre>")
            .map_or("", |end| &rest[at + end..]);
    }
    out + rest
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 2000, failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn parse_and_render_never_panic(source in note()) {
        let doc = parse(&source);
        for r in doc.code().iter().chain(doc.comments()).chain(doc.highlights()) {
            prop_assert!(source.get(r.clone()).is_some());
        }
        render_html(&source, &RenderOptions::default());
        let _ = rename_links(&source, "Private plan", "Renamed");
    }

    #[test]
    fn published_html_has_no_comment_text_or_aliased_private_titles(source in note()) {
        let snapshot = publish::snapshot(&source);
        prop_assert_eq!(publish::snapshot(&snapshot), snapshot.clone());
        let html = publish::render(&snapshot, |_| Target::Note { href: None });
        for word in comment_words(&source) {
            prop_assert!(!html.contains(&word), "{} from a comment in {}", word, html);
        }
        let shown = outside_pre(&html);
        prop_assert!(!shown.contains("Private"), "private title in {}", shown);
    }

    #[test]
    fn rendered_html_has_no_comment_text(source in note()) {
        let html = render_html(&source, &RenderOptions::default());
        for word in comment_words(&source) {
            prop_assert!(!html.contains(&word), "{} from a comment in {}", word, html);
        }
    }
}

/// The `S<n>Z` words that the parser finds inside comments.
fn comment_words(source: &str) -> Vec<String> {
    let doc = parse(source);
    source
        .match_indices('S')
        .filter(|(at, _)| doc.comments().iter().any(|c| c.contains(at)))
        .map(|(at, _)| source[at..=at + source[at..].find('Z').unwrap()].to_string())
        .collect()
}
