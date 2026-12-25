//! The Markdown renderer against the implementations it replaced. The
//! fixtures in `markdown/` were written from `markdown/corpus.json` by
//! `make_client_fixtures.mjs` (the client's `markdown.ts`) and by the former
//! Rails server's `publication.rb` (`publication.json`).

use aquamarine_core::markdown::publish::{self, Target};
use aquamarine_core::markdown::{
    KnownImages, LinkView, RenderOptions, WikiLink, parse, render_html, without_new_images,
};
use aquamarine_core::note_write::appended;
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

// The rules publication.json was written with.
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
fn snapshot_matches_the_server_except_for_a_comment_after_frontmatter() {
    for case in cases() {
        // The server paired a `%%` in the frontmatter with the next one, so
        // the frontmatter and ` x `, a comment in the app, were published.
        let expected = match case.name.as_str() {
            "comment in frontmatter" => "---\nnote: 50\n---\nbody  visible",
            _ => case.server["snapshot"].as_str().unwrap(),
        };
        assert_eq!(publish::snapshot(&case.source), expected, "{}", case.name);
    }
}

#[test]
fn view_matches_the_server_except_for_escaped_link_text() {
    // The server writes link text as it is; the view escapes `[`, `]`, `\`,
    // `%` and `` ` `` in muted spans and `%`, `` ` `` and `<` in link text, so
    // the text cannot open a comment, code span or wikilink when rendered.
    let differ = differing(|c| {
        publish::view(c.server["snapshot"].as_str().unwrap(), resolve)
            != c.server["view"].as_str().unwrap()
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
    let expected: [(&str, &str); 6] = [
        // The client finds code with @lezer/markdown, which reads a backtick
        // after an escaped one as opening a code span.
        ("publishing test comments", "lezer code spans"),
        // The client shows a file embed as not available, as published pages
        // do; `exists` here draws every wikilink as a link.
        ("embeds", "file embeds"),
        ("publishing test links", "file embeds"),
        // The client labels a link written as its own address by its host.
        ("markdown links", "address labels"),
        // The client sanitizes raw HTML and keeps it; here it is text.
        ("HTML block over blank lines", "raw HTML"),
        ("script", "raw HTML"),
    ];
    let mut expected: Vec<&str> = expected.iter().map(|(name, _)| *name).collect();
    let mut differ: Vec<&str> = differ.iter().map(String::as_str).collect();
    expected.sort_unstable();
    differ.sort_unstable();
    assert_eq!(differ, expected);
}

/// `parity_corpus.json` is shared with the client's `markdown.test.js`:
/// both renderers must write each `has` fragment and none of the `lacks`
/// fragments. Fragments leave out valueless attributes, which the client's
/// DOM writes as `=""`.
#[test]
fn renders_the_parity_fixture() {
    let corpus: Vec<Value> =
        serde_json::from_str(include_str!("markdown/parity_corpus.json")).unwrap();
    for case in corpus {
        let source = case["source"].as_str().unwrap();
        let html = if case["published"].as_bool() == Some(true) {
            publish::render(&publish::snapshot(source), |_| Target::Missing)
        } else {
            render_html(source, &RenderOptions { link: &exists })
        };
        let html = normalize(&html);
        let fragments = |key: &str| -> Vec<String> {
            case[key]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| normalize(v.as_str().unwrap()))
                .collect()
        };
        for part in fragments("has") {
            assert!(
                html.contains(&part),
                "{}: {part} missing from {html}",
                case["name"]
            );
        }
        for part in fragments("lacks") {
            assert!(
                !html.contains(&part),
                "{}: {part} found in {html}",
                case["name"]
            );
        }
    }
}

#[test]
fn wikilinks_carry_their_parts() {
    let source = "x [[Trip to Lisbon#Day 1|the trip]] ![[ Packing list ]] [[A|]] [[Day\\|then]]";
    let doc = parse(source);
    let links: Vec<_> = doc
        .wikilinks()
        .iter()
        .map(|l| {
            (
                &source[l.range.clone()],
                l.embed,
                l.title.as_str(),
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
                Some("the trip"),
                "the trip"
            ),
            (
                "![[ Packing list ]]",
                true,
                "Packing list",
                None,
                "Packing list"
            ),
            ("[[A|]]", false, "A", Some(""), "A"),
            // A table cell's escaped bar.
            ("[[Day\\|then]]", false, "Day", Some("then"), "then"),
        ]
    );
}

#[test]
fn parse_reports_code_and_comments() {
    let source = "---\nk: %%v\n---\na %%c%% `%%d%%`\n<!-- e";
    let doc = parse(source);
    let texts = |ranges: &[std::ops::Range<usize>]| {
        ranges
            .iter()
            .map(|r| source[r.clone()].to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(texts(doc.code()), ["`%%d%%`"]);
    assert_eq!(texts(doc.comments()), ["%%c%%", "<!-- e"]);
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
    for opener in ["[[a", "[a", "![[a|", "[a](<", "![a](b.md \""] {
        let source = opener.repeat(60_000);
        let started = std::time::Instant::now();
        assert!(parse(&source).wikilinks().is_empty());
        assert_eq!(publish::view(&publish::snapshot(&source), resolve), source);
        let took = started.elapsed();
        eprintln!("{opener:?} x 60000: {took:?}");
        assert!(took.as_secs() < 5, "{opener:?} took {took:?}");
    }
    let long = [
        "](",
        "]:",
        "![",
        "![[a|",
        "```\n",
        "<img ",
        "<!--",
        "<!-- a -->",
        "\n\n```\n<img a>\n```\n",
        "x\n```\n<img a>\n```\n",
        "- a\n\n  ```\n  <img a>\n  ```\n\n",
        "\n\n[a]: b\n",
    ];
    for opener in long {
        let source = opener.repeat(100_000 / opener.len());
        let started = std::time::Instant::now();
        without_new_images(&source, &KnownImages::of(&[&source]), |_| false);
        without_new_images(&source, &KnownImages::default(), |_| false);
        let took = started.elapsed();
        eprintln!("{opener:?}, 100 KB, twice: {took:?}");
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
fn fenced_code_in_a_known_language_gets_token_spans_on_published_pages() {
    let source =
        "```ts\nconst a = \"<b>\"; // [[Secret plan]] %%x%%\n```\n\n```text\nconst a\n```\n";
    let html = publish::render(&publish::snapshot(source), resolve);
    assert!(
        html.contains("<pre><code class=\"language-ts\"><span class=\"tok-keyword\">const</span> a = <span class=\"tok-string\">&quot;&lt;b&gt;&quot;</span>; <span class=\"tok-comment\">// [[Secret plan]] %%x%%</span>\n</code></pre>"),
        "{html}"
    );
    assert!(
        html.contains("<pre><code class=\"language-text\">const a\n</code></pre>"),
        "{html}"
    );
    let class = render_html("```\"><script>\nx\n```\n", &RenderOptions::default());
    assert!(!class.contains("<script>"), "{class}");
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
    // A `%%` in the frontmatter opens no comment in the app, so the second
    // `%%` opens one there that runs to the end.
    for source in ["`%%` a %%secret%%", "---\n%%\n---\na%%secret"] {
        let html = publish::render(&publish::snapshot(source), |_| Target::Missing);
        assert!(!html.contains("secret"), "{source:?}: {html}");
    }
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
fn attached_images_are_shown_from_the_address_given() {
    let source = "![[Trips/beach (1) `x`.png|300]]\n\n![[beach (1) `x`.png|the `x` beach <b>]]\n\n![[report.pdf]]\n\n| pic |\n| --- |\n| ![[beach (1) `x`.png\\|a dog\\|200x100]] |\n";
    let resolve = |l: &WikiLink| match publish::file_name(&l.title) {
        "beach (1) `x`.png" => Target::Image {
            src: "/p/trip/files/beach%20%281%29%20%60x%60.png".into(),
        },
        _ => Target::Missing,
    };
    let html = publish::render(&publish::snapshot(source), resolve);
    assert!(
        html.contains(
            r#"<img src="/p/trip/files/beach%20%281%29%20%60x%60.png" alt="" width="300" />"#
        ),
        "{html}"
    );
    // Obsidian's size after the alt text, in a table cell as well.
    assert!(
        html.contains(r#"<td><img src="/p/trip/files/beach%20%281%29%20%60x%60.png" alt="a dog" width="200" height="100" /></td>"#),
        "{html}"
    );
    // The `|` text describes the picture, read as written.
    assert!(
        html.contains(
            r#"<img src="/p/trip/files/beach%20%281%29%20%60x%60.png" alt="the `x` beach &lt;b&gt;" />"#
        ),
        "{html}"
    );
    assert!(html.contains("File not available"), "{html}");
    assert!(!html.contains("Trips/"), "{html}");
}

#[test]
fn an_unclosed_or_altered_align_line_stays_text() {
    for source in [
        "<div align=\"center\">\n\ntext\n",
        "</div>\n\n<div align=\"center\">\n\ntext\n",
        "<div align=\"center\" onclick=\"x\">\n\ntext\n\n</div>\n",
    ] {
        let html = render_html(source, &RenderOptions { link: &exists });
        assert!(!html.contains("<div"), "{source}: {html}");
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
        for r in doc.code().iter().chain(doc.comments()) {
            prop_assert!(source.get(r.clone()).is_some());
        }
        render_html(&source, &RenderOptions::default());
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

/// The client's `new_images.test.ts` opens the expected texts in the editor
/// and reads them as a plain CommonMark viewer does.
/// `first` is a write before `text`, which is then appended to it, or takes
/// the place of its line `line`. `record` is a text the person wrote, which
/// `text` changes in the same way.
#[test]
fn an_ai_adds_no_image_that_loads() {
    let table: Value = serde_json::from_str(include_str!("fixtures/new_images.json")).unwrap();
    let allowed = table["allowed"].as_array().unwrap();
    for case in table["cases"].as_array().unwrap() {
        let write = |text: &str, stored: &str| {
            without_new_images(text, &KnownImages::of(&[stored]), |address| {
                allowed.iter().any(|a| a == address)
            })
        };
        let given = |key: &str| case[key].as_str();
        let sent = given("text").unwrap();
        let before = match given("first") {
            Some(first) => Some(write(first, given("stored").unwrap_or(""))),
            None => given("record").map(str::to_string),
        };
        let text = match before {
            Some(before) => {
                let part = write(sent, &before);
                let whole = match given("line") {
                    Some(line) => before.replacen(line, &part, 1),
                    None => appended(&before, &part),
                };
                write(&whole, &before)
            }
            None => write(sent, given("stored").unwrap_or("")),
        };
        assert_eq!(text, case["expected"], "{}", case["name"]);
        let page = render_html(&publish::snapshot(&text), &RenderOptions::default());
        let loads = page.split("<img").skip(1).any(|tag| {
            let tag = tag.split('>').next().unwrap().to_lowercase();
            tag.contains("evil.example")
        });
        assert!(!loads, "{}: {page}", case["name"]);
    }
}

/// An open fence or a definition in one text says nothing about another.
#[test]
fn each_text_of_a_record_is_read_apart() {
    let image = "![o](https://pics.example/old.png)";
    let known = KnownImages::of(&["```", image]);
    let text = format!("New {image}");
    assert_eq!(without_new_images(&text, &known, |_| false), text);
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
