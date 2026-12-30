//! A page's main part as the Markdown a clipped note holds: paragraphs,
//! headings, lists, quotes, code and links, nothing else. Text is escaped so
//! that the page cannot add tags, links to notes, highlights, comments or
//! formatting the page did not have; code keeps its text as written, since
//! the workspace reads no tags or links in code.
use std::collections::HashMap;

use aquamarine_core::untrusted;

use super::{absolute, attr};
use crate::routes::ai::web_fetch::{VOID, hidden};
use crate::routes::ai::web_search::decoded;

/// Elements whose text is not markup, read through to their close.
const RAW: &[&str] = &["script", "style"];
/// Elements a reader does not see.
const UNSEEN: &[&str] = &["noscript", "template", "head", "title", "img", "svg"];
/// Elements that start a paragraph and end one.
const BLOCK: &[&str] = &[
    "p",
    "div",
    "section",
    "article",
    "main",
    "header",
    "footer",
    "figure",
    "figcaption",
    "table",
    "thead",
    "tbody",
    "tr",
    "dl",
    "dt",
    "dd",
    "address",
    "details",
    "summary",
    "li",
    "br",
    "hr",
];
/// Elements an opening tag of the same name ends when left open.
const SELF_ENDING: &[&str] = &["p", "li", "dt", "dd"];
/// Elements kept inside one another. The tree is read and dropped by
/// recursion, so a page must not choose how deep it goes.
const MAX_DEPTH: usize = 100;

enum Node {
    Text(String),
    Element {
        name: String,
        tag: String,
        children: Vec<Node>,
    },
}

/// `html` as Markdown, read against `base`. A first heading that says
/// `title`, which the note shows already, is left out; past `limit`
/// characters the rest is left out after `cut_note`.
pub(super) fn markdown(
    html: &str,
    base: &str,
    title: Option<&str>,
    limit: usize,
    cut_note: &str,
) -> String {
    let mut md = Md {
        base,
        title: title.map(str::trim),
        ..Md::default()
    };
    md.nodes(&tree(html));
    md.flush();
    let mut out = String::new();
    for block in md.blocks {
        if out.chars().count() + block.chars().count() > limit {
            if out.is_empty() {
                out = block.chars().take(limit).collect();
            }
            out.push_str("\n\n");
            out.push_str(cut_note);
            break;
        }
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        out.push_str(&block);
    }
    untrusted::clean(&out)
}

/// Plain text as Markdown, a paragraph for each line.
pub(super) fn text_markdown(text: &str) -> String {
    let blocks: Vec<String> = text
        .lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|line| !line.is_empty())
        .map(|line| paragraph(&escaped(&line)))
        .collect();
    untrusted::clean(&blocks.join("\n\n"))
}

/// `url` as the address of a Markdown link, written so that it can end
/// neither the link nor a table cell and opens no comment or wikilink.
pub(crate) fn link_address(url: &str) -> String {
    let mut out = String::with_capacity(url.len());
    let mut chars = url.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '%' if chars.peek() == Some(&'%') => out.push_str("%25"),
            '[' if chars.peek() == Some(&'[') => out.push_str("%5B"),
            ' ' => out.push_str("%20"),
            '(' => out.push_str("%28"),
            ')' => out.push_str("%29"),
            '<' => out.push_str("%3C"),
            '>' => out.push_str("%3E"),
            '|' => out.push_str("%7C"),
            '\\' => out.push_str("%5C"),
            _ => out.push(c),
        }
    }
    out
}

/// `html` as a tree, read leniently: a closing tag ends the nearest open
/// element of its name and those inside it, one with no open element of its
/// name is passed over, and what never closes ends with the page. What is
/// inside an element past `MAX_DEPTH` goes beside it instead, unless a
/// reader does not see it.
fn tree(html: &str) -> Vec<Node> {
    /// An element not closed yet.
    #[derive(Default)]
    struct Open {
        name: String,
        tag: String,
        children: Vec<Node>,
        /// How many elements of each name are open in it past `MAX_DEPTH`.
        past: HashMap<String, usize>,
    }
    // Same byte offsets as `html`: only ASCII letters change case.
    let lower = html.to_ascii_lowercase();
    let mut open = vec![Open::default()];
    let close = |open: &mut Vec<Open>| {
        if let Some(Open {
            name,
            tag,
            children,
            ..
        }) = open.pop()
        {
            let parent = &mut open.last_mut().expect("the root stays open").children;
            parent.push(Node::Element {
                name,
                tag,
                children,
            });
        }
    };
    let mut at = 0;
    while let Some(lt) = lower[at..].find('<').map(|found| at + found) {
        if lt > at {
            push_text(&mut open.last_mut().expect("root").children, &html[at..lt]);
        }
        let rest = &lower[lt..];
        if rest.starts_with("<!--") {
            at = rest.find("-->").map_or(html.len(), |end| lt + end + 3);
            continue;
        }
        let closing = rest.starts_with("</");
        let name: String = rest[if closing { 2 } else { 1 }..]
            .chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect();
        if name.is_empty() && !rest.starts_with("<!") && !rest.starts_with("<?") && !closing {
            // A "<" in the text, as in "a < b".
            push_text(&mut open.last_mut().expect("root").children, "<");
            at = lt + 1;
            continue;
        }
        let Some(tag_end) = rest.find('>').map(|end| lt + end + 1) else {
            break;
        };
        at = tag_end;
        if name.is_empty() {
            continue;
        }
        if closing {
            let inside = |e: &Open| e.past.get(&name).is_some_and(|count| *count > 0);
            if let Some(depth) = open.iter().rposition(|e| e.name == name || inside(e)) {
                let past = inside(&open[depth]);
                while open.len() > depth + usize::from(past) {
                    close(&mut open);
                }
                if past && let Some(count) = open[depth].past.get_mut(&name) {
                    *count -= 1;
                }
            }
            continue;
        }
        let tag = html[lt..tag_end].to_string();
        if RAW.contains(&name.as_str()) {
            let end = format!("</{name}");
            at = lower[at..]
                .find(&end)
                .and_then(|found| Some(at + found + lower[at + found..].find('>')? + 1))
                .unwrap_or(html.len());
            continue;
        }
        if SELF_ENDING.contains(&name.as_str()) && open.last().is_some_and(|e| e.name == name) {
            close(&mut open);
        }
        let holds = !VOID.contains(&name.as_str()) && !tag.ends_with("/>");
        // `open` starts with the page itself. A list shows only its items, so
        // it needs a level for them too; an element that is not shown may go
        // one level deeper, so that its text stays out.
        let room = if UNSEEN.contains(&name.as_str()) || hidden(&tag) {
            MAX_DEPTH + 1
        } else if matches!(name.as_str(), "ul" | "ol") {
            MAX_DEPTH - 1
        } else {
            MAX_DEPTH
        };
        if holds && open.len() <= room {
            open.push(Open {
                name,
                tag,
                ..Open::default()
            });
            continue;
        }
        let parent = open.last_mut().expect("root");
        if holds {
            let count = parent.past.entry(name.clone()).or_default();
            if *count == 0 || !SELF_ENDING.contains(&name.as_str()) {
                *count += 1;
            }
        }
        parent.children.push(Node::Element {
            name,
            tag,
            children: vec![],
        });
    }
    if at < html.len() {
        push_text(&mut open.last_mut().expect("root").children, &html[at..]);
    }
    while open.len() > 1 {
        close(&mut open);
    }
    open.pop().map(|root| root.children).unwrap_or_default()
}

fn push_text(nodes: &mut Vec<Node>, raw: &str) {
    if let Some(Node::Text(text)) = nodes.last_mut() {
        text.push_str(raw);
    } else {
        nodes.push(Node::Text(raw.to_string()));
    }
}

#[derive(Default)]
struct Md<'a> {
    base: &'a str,
    /// The note's title, until a block is written.
    title: Option<&'a str>,
    blocks: Vec<String>,
    line: String,
}

impl<'a> Md<'a> {
    fn nested(&self) -> Md<'a> {
        Md {
            base: self.base,
            ..Md::default()
        }
    }

    /// The paragraph so far as a block.
    fn flush(&mut self) {
        let line = self.line.trim();
        if !line.is_empty() {
            self.blocks.push(paragraph(line));
            self.title = None;
        }
        self.line.clear();
    }

    fn block(&mut self, block: String) {
        self.flush();
        if !block.trim().is_empty() {
            self.blocks.push(block);
            self.title = None;
        }
    }

    fn nodes(&mut self, nodes: &[Node]) {
        for node in nodes {
            self.node(node);
        }
    }

    /// `nodes` as one line of Markdown.
    fn inline(&self, nodes: &[Node]) -> String {
        let mut md = self.nested();
        md.nodes(nodes);
        md.flush();
        md.blocks.join(" ")
    }

    /// Adds `next` to the line, where the end of an element must not make a
    /// mark of two characters that `escaped` saw one at a time.
    fn join(&mut self, next: &str) {
        let first = next.chars().next().unwrap_or_default();
        let mark = match self.line.chars().last() {
            Some('#') if first.is_alphanumeric() || first == '_' => "&#35;",
            Some('%') if first == '%' || next.starts_with("&#37;") => "&#37;",
            Some('=') if first == '=' || next.starts_with("&#61;") => "&#61;",
            Some('!') if first == '[' => "\\!",
            _ => "",
        };
        if !mark.is_empty() {
            self.line.pop();
            self.line.push_str(mark);
        }
        self.line.push_str(next);
    }

    fn text(&mut self, raw: &str) {
        let text = decoded(raw);
        let mut words = text.split_whitespace().peekable();
        if words.peek().is_none() {
            if !text.is_empty() && !self.line.is_empty() && !self.line.ends_with(' ') {
                self.line.push(' ');
            }
            return;
        }
        if text.starts_with(char::is_whitespace) && !self.line.ends_with(' ') {
            self.line.push(' ');
        }
        self.join(&escaped(&words.collect::<Vec<_>>().join(" ")));
        if text.ends_with(char::is_whitespace) {
            self.line.push(' ');
        }
    }

    fn node(&mut self, node: &Node) {
        let Node::Element {
            name,
            tag,
            children,
        } = node
        else {
            if let Node::Text(raw) = node {
                self.text(raw);
            }
            return;
        };
        if UNSEEN.contains(&name.as_str()) || hidden(tag) {
            return;
        }
        match name.as_str() {
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                self.flush();
                let text = self.inline(children);
                let first = self.blocks.is_empty();
                if first && self.title.is_some_and(|t| plain(children) == t) {
                    self.title = None;
                    return;
                }
                let level = name[1..].parse::<usize>().unwrap_or(4).min(4);
                if !text.is_empty() {
                    self.block(format!("{} {text}", "#".repeat(level)));
                }
            }
            "ul" | "ol" => {
                let ordered = name == "ol";
                let mut items = Vec::new();
                for child in children {
                    let Node::Element { name, children, .. } = child else {
                        continue;
                    };
                    if name != "li" {
                        continue;
                    }
                    let mut md = self.nested();
                    md.nodes(children);
                    md.flush();
                    if md.blocks.is_empty() {
                        continue;
                    }
                    let marker = if ordered {
                        format!("{}. ", items.len() + 1)
                    } else {
                        "- ".to_string()
                    };
                    let indent = " ".repeat(marker.len());
                    let body = md.blocks.join("\n");
                    let mut lines = body.lines();
                    let mut item = format!("{marker}{}", lines.next().unwrap_or_default());
                    for line in lines {
                        item.push('\n');
                        if !line.is_empty() {
                            item.push_str(&indent);
                            item.push_str(line);
                        }
                    }
                    items.push(item);
                }
                self.block(items.join("\n"));
            }
            "blockquote" => {
                let mut md = self.nested();
                md.nodes(children);
                md.flush();
                let quoted: Vec<String> = md
                    .blocks
                    .join("\n\n")
                    .lines()
                    .map(|line| {
                        if line.is_empty() {
                            ">".into()
                        } else {
                            format!("> {line}")
                        }
                    })
                    .collect();
                self.block(quoted.join("\n"));
            }
            "pre" => {
                let mut code = String::new();
                raw_text(children, &mut code);
                let code = decoded(&code);
                let code = code.strip_prefix('\n').unwrap_or(&code).trim_end();
                if code.trim().is_empty() {
                    return;
                }
                let fence = "`".repeat(longest_run(code, '`').max(2) + 1);
                let lang = language(tag)
                    .or_else(|| first_code_tag(children).and_then(language))
                    .unwrap_or_default();
                self.block(format!("{fence}{lang}\n{code}\n{fence}"));
            }
            "code" | "kbd" | "samp" => {
                let mut code = String::new();
                raw_text(children, &mut code);
                let code = decoded(&code)
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ");
                if code.is_empty() {
                    return;
                }
                let ticks = "`".repeat(longest_run(&code, '`') + 1);
                let pad = if code.starts_with('`') || code.ends_with('`') {
                    " "
                } else {
                    ""
                };
                self.line
                    .push_str(&format!("{ticks}{pad}{code}{pad}{ticks}"));
            }
            "a" => {
                let label = self.inline(children);
                if label.is_empty() {
                    return;
                }
                match attr(tag, "href").and_then(|href| absolute(self.base, &href)) {
                    Some(url) => {
                        self.join(&format!("[{label}]({})", link_address(&url)));
                    }
                    None => self.join(&label),
                }
            }
            "td" | "th" => {
                if !self.line.is_empty() && !self.line.ends_with(' ') {
                    self.line.push(' ');
                }
                self.nodes(children);
                self.line.push(' ');
            }
            block if BLOCK.contains(&block) => {
                self.flush();
                self.nodes(children);
                self.flush();
            }
            _ => self.nodes(children),
        }
    }
}

/// The text of `nodes` as written, for code: no whitespace collapsed, a
/// line break for each `<br>`.
fn raw_text(nodes: &[Node], out: &mut String) {
    for node in nodes {
        match node {
            Node::Text(text) => out.push_str(text),
            Node::Element { name, .. } if name == "br" => out.push('\n'),
            Node::Element { children, .. } => raw_text(children, out),
        }
    }
}

/// What `nodes` say, whitespace collapsed, for comparing with the title.
fn plain(nodes: &[Node]) -> String {
    let mut text = String::new();
    raw_text(nodes, &mut text);
    decoded(&text)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn first_code_tag(nodes: &[Node]) -> Option<&str> {
    nodes.iter().find_map(|node| match node {
        Node::Element { name, tag, .. } if name == "code" => Some(tag.as_str()),
        _ => None,
    })
}

/// The language a `language-x` or `lang-x` class names.
fn language(tag: &str) -> Option<String> {
    attr(tag, "class")?
        .split_whitespace()
        .find_map(|class| {
            class
                .strip_prefix("language-")
                .or_else(|| class.strip_prefix("lang-"))
        })
        .map(|lang| {
            lang.chars()
                .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '_' | '#'))
                .take(20)
                .collect::<String>()
        })
        .filter(|lang| !lang.is_empty())
}

fn longest_run(text: &str, c: char) -> usize {
    let (mut longest, mut run) = (0, 0);
    for ch in text.chars() {
        run = if ch == c { run + 1 } else { 0 };
        longest = longest.max(run);
    }
    longest
}

/// `text` as Markdown that shows it as written. A `#` that would start a
/// tag, and the first character of `%%` and `==`, are written as entities,
/// since the workspace reads tags, comments and highlights before Markdown
/// escapes; Markdown's own marks are escaped with a backslash, which also
/// keeps `[[` from being a link to a note.
fn escaped(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut before: Option<char> = None;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        let next = chars.peek().copied();
        let tag = c == '#'
            && !before
                .is_some_and(|b| b.is_ascii_alphanumeric() || matches!(b, '_' | '/' | '&' | '#'))
            && next.is_some_and(|n| n.is_alphanumeric() || n == '_');
        match c {
            '#' if tag => out.push_str("&#35;"),
            '%' if next == Some('%') => out.push_str("&#37;"),
            '=' if next == Some('=') => out.push_str("&#61;"),
            '\\' | '`' | '*' | '[' | ']' | '<' | '>' | '~' | '|' => {
                out.push('\\');
                out.push(c);
            }
            _ => out.push(c),
        }
        before = Some(c);
    }
    out
}

/// `line` as a paragraph: a start that Markdown would read as a heading,
/// list item or rule is escaped.
fn paragraph(line: &str) -> String {
    let ends_marker = |after: &str| after.is_empty() || after.starts_with(' ');
    let first = line.chars().next().unwrap_or_default();
    let after = &line[first.len_utf8()..];
    if matches!(first, '#' | '-' | '+') && (ends_marker(after) || after.starts_with(first)) {
        return format!("\\{line}");
    }
    let digits = line.chars().take_while(char::is_ascii_digit).count();
    if (1..=9).contains(&digits)
        && line[digits..].starts_with(['.', ')'])
        && ends_marker(&line[digits + 1..])
    {
        return format!("{}\\{}", &line[..digits], &line[digits..]);
    }
    line.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_address_cannot_end_its_link_or_open_other_markup() {
        let cases = [
            (
                "https://a.org/x_(y)?q=a b",
                "https://a.org/x_%28y%29?q=a%20b",
            ),
            ("https://a.org/%20", "https://a.org/%20"),
            ("https://a.org/%%20%%%", "https://a.org/%25%20%25%25%"),
            ("https://a.org/#[[[x]]", "https://a.org/#%5B%5B[x]]"),
            ("https://a.org/#<b>|c\\", "https://a.org/#%3Cb%3E%7Cc%5C"),
        ];
        for (url, want) in cases {
            assert_eq!(link_address(url), want, "{url}");
        }
    }

    #[test]
    fn an_article_keeps_its_headings_lists_quotes_code_and_links() {
        let html = "\
            <h1>Tide tables</h1>\
            <p>Two <a href=\"/tides?day=1\">high tides</a> a day, see <a href=\"javascript:alert(1)\">this</a>.</p>\
            <h2>A worked example</h2>\
            <ul><li>Check the <em>swell</em><li>Leave by <b>20:05</b>\
              <ol><li>Pack</li><li>Go</li></ol></li></ul>\
            <blockquote><p>Never turn your back on the sea.</p><p>Old saying</p></blockquote>\
            <h3>Script</h3>\
            <pre><code class=\"language-sh\">tide --at 09:40 &amp;&amp; echo ok\n# not a tag [[nor a link]]\n</code></pre>\
            <p>Run <code>tide</code> first. #walks [[Secret]] ==loud== %%hidden%% *bold*</p>\
            <h5>Small</h5><p>1. not a list</p><p>- nor this</p>";
        let want = "\
## A worked example

- Check the swell
- Leave by 20:05
  1. Pack
  2. Go

> Never turn your back on the sea.
>
> Old saying

### Script

```sh
tide --at 09:40 && echo ok
# not a tag [[nor a link]]
```

Run `tide` first. &#35;walks \\[\\[Secret\\]\\] &#61;=loud&#61;= &#37;%hidden&#37;% \\*bold\\*

#### Small

1\\. not a list

\\- nor this";
        let got = markdown(
            html,
            "https://example.com/a/",
            Some("Tide tables"),
            10_000,
            "CUT",
        );
        let first = "Two [high tides](https://example.com/tides?day=1) a day, see this.\n\n";
        assert_eq!(got, format!("{first}{want}"));
    }

    #[test]
    fn a_heading_that_is_not_the_first_block_stays_and_long_pages_are_cut() {
        let html = "<p>Intro</p><h1>Tide tables</h1><p>One</p><p>Two</p>";
        assert_eq!(
            markdown(
                html,
                "https://example.com/",
                Some("Tide tables"),
                100,
                "CUT"
            ),
            "Intro\n\n# Tide tables\n\nOne\n\nTwo"
        );
        assert_eq!(
            markdown(html, "https://example.com/", None, 20, "CUT"),
            "Intro\n\n# Tide tables\n\nCUT"
        );
    }

    #[test]
    fn unseen_and_unclosed_elements_leave_the_text_a_reader_sees() {
        let html = "<div><p>Open<p hidden>Hidden</p><noscript>No script</noscript>\
                    <script>if (a<b) { x = \"</div>\" }</script><p>Shut</div><p>After";
        assert_eq!(
            markdown(html, "https://example.com/", None, 1000, "CUT"),
            "Open\n\nShut\n\nAfter"
        );
    }

    #[test]
    fn a_deeply_nested_page_keeps_its_text_within_a_worker_threads_stack() {
        for (open, close) in [
            ("<i>", "</i>"),
            ("<ul><li>", "</li></ul>"),
            ("<b><ul><li>", "</li></ul></b>"),
            ("<blockquote>", "</blockquote>"),
            ("<div>", ""),
        ] {
            let times = 60_000;
            let html = format!(
                "<p>First</p>{}<p>Deep<p hidden>Hidden</p><div hidden>Hidden</div><p>Deeper</p>{}<p>Last</p>",
                open.repeat(times),
                close.repeat(times)
            );
            // Tokio's default stack size.
            let read = std::thread::Builder::new()
                .stack_size(2 * 1024 * 1024)
                .spawn(move || markdown(&html, "https://example.com/", None, 1000, "CUT"))
                .expect("the thread starts")
                .join()
                .expect("the page is read");
            assert_eq!(
                read.split_whitespace()
                    .filter(|word| !matches!(*word, "-" | ">"))
                    .collect::<Vec<_>>(),
                ["First", "Deep", "Deeper", "Last"],
                "{open}"
            );
        }
    }

    #[test]
    fn text_cannot_add_tags_links_highlights_or_comments() {
        let cases = [
            (
                "See #news and [[Secret]]",
                "See &#35;news and \\[\\[Secret\\]\\]",
            ),
            ("C# and a#b, #1st", "C# and a#b, &#35;1st"),
            ("&#35; stays, ## two", "&#35; stays, ## two"),
            ("==loud== %%gone%%", "&#61;=loud&#61;= &#37;%gone&#37;%"),
        ];
        for (text, want) in cases {
            assert_eq!(escaped(text), want, "{text}");
        }
    }

    #[test]
    fn elements_inside_a_mark_cannot_add_it() {
        let html = "<i>#</i>tag <b>%</b>%gone%<b>%</b> <b>=</b>=hot=<b>=</b> Hi!<a href=\"/p.png\">x</a> <u>#</u>two";
        assert_eq!(
            markdown(html, "https://e.org/", None, 1000, "CUT"),
            "&#35;tag &#37;%gone&#37;% &#61;=hot&#61;= Hi\\![x](https://e.org/p.png) &#35;two"
        );
    }

    #[test]
    fn plain_text_is_one_paragraph_a_line_and_cannot_add_tags() {
        assert_eq!(
            text_markdown("# Notes\n\n  see   #news\n- item"),
            "\\# Notes\n\nsee &#35;news\n\n\\- item"
        );
    }
}
