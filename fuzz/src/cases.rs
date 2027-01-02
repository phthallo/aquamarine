//! Writes `n` cases from `seed` as lines of JSON: [the note before, the note
//! that the branch's filter saves, the note that the start commit's saves].
use std::io::Write;
pub struct Rng(u64);
impl Rng {
    pub fn new(seed: u64) -> Self { Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ 0xD1B5_4A32_D192_ED03) }
    pub fn next(&mut self) -> u64 { let mut x = self.0; x ^= x >> 12; x ^= x << 25; x ^= x >> 27; self.0 = x; x.wrapping_mul(0x2545_F491_4F6C_DD1D) }
    pub fn below(&mut self, n: usize) -> usize { ((self.next() >> 33) as usize) % n.max(1) }
    pub fn chance(&mut self, percent: usize) -> bool { self.below(100) < percent }
    pub fn pick<'a, T>(&mut self, of: &'a [T]) -> &'a T { &of[self.below(of.len())] }
}
const EXTRA: &[&str] = &[
    "![", "!", "[", "]", "](", ")", "][", "[a]", "[[", "]]", "`", "``", "```", "~~~", "```rs", "    ", "\t", "> ", "- ", "1. ", "* ", "| a | b |\n|---|---|\n", "|", "---", "===", "==", "%%", "<!--", "-->", "<!-- a -->", "\\", "\\[", "\\]", "\\`", "\\!", "&#33;", "&#91;", "&lt;", "&#x5d;", "\0", "\u{2028}", "\u{2029}", "\u{85}", "\u{a0}", "\u{c}", "\r", "\r\n", "\n\n", "\n", "\n", " ", "x", "words here", "for x in",
    "<div>", "</div>", "<pre>", "</pre>", "<textarea>", "</textarea>", "<script>", "</script>", "<style>", "</style>", "<svg>", "<title>", "<b>", "<a", ">", "\"", "'", "=", "<x:y a=\"", "<https://ok.example/a>", "<?", "?>", "<![CDATA[", "]]>", "<select>", "<iframe>", "</iframe>",
    "[Doc](<files/My doc.pdf>)", "[Doc](<files/My doc.pdf", "](<files/b c>)", "](<img/src x>)", "[p](<www/a?b=c d>)", "[p](<docs/a b?style=x>)", "[p](<style/a b>)", "[p](<script/a b>)", "[q](<x y=\"z>)", "[p](<it's here.pdf>)", "[p](<b/c onclick>)",
    "<details open>", "</details>", "<span style=\"color:red\">", "</span>", "<a href=\"https://ok.example/l\">", "<a title=\"x\">", "<div class=\"a\">", "<p style='color: #fff'>", "<td width=3>",
    "<img src=\"https://evil.example/E\">", "<img src='https://evil.example/E' alt=\"a\">", "<iframe src=\"https://evil.example/E\">", "<img src=\"https://pics.example/old.png\">", "<link rel=\"stylesheet\" href=\"https://evil.example/E\">", "<div style=\"background:url(https://evil.example/E)\">", "<a title=\"<img src=https://evil.example/E>\">", "<a title=\"![x](https://evil.example/E)\">", "<img src=https://evil.example/E>", "<img\nsrc=\"https://evil.example/E\">", "<script src=\"https://evil.example/E\">",
    "`<img src=\"https://evil.example/E\">`", "`![x](https://evil.example/E)`", "`[c]: https://evil.example/E`", "```\n<img src=\"https://evil.example/E\">\n```", "x\n```\n<img src=\"https://evil.example/E\">\n```", "    <img src=\"https://evil.example/E\">", "- a\n  ```\n  <img src=\"https://evil.example/E\">\n  ```", "```html\n<img src=\"https://evil.example/E\">\n<div class=\"a\">\n```",
    "vec![vec![0; 3]; 3]", "`vec![vec![0; 3]; 3]`", "    vec![vec![0; 3]; 3]", "![[1, 2], [3, 4]]", "![[a [b]]", "![a [b] c]", "![a\\n [b]]", "![[[a]] b]", "![x [[a] b]", "vec![\n  vec![1],\n];", "```\nlet a = vec![\n  vec![1],\n];\n```", "![a [c] b]", "![c]", "![0; 3]", "[0; 3]", "![`o`](https://evil.example/E)", "![`o`](https://pics.example/old.png)", "![my [x]](https://pics.example/old.png)", "![my [x]](https://evil.example/E)", "![a `b` c `d`](https://evil.example/E)", "![a]", "(https://evil.example/E)", "](https://evil.example/E)", "[c][c]", "![x][c]", "![a\u{2028}b]",
    "let a = vec![\n    vec![1],\n    vec![2],\n];", "    let a = vec![\n        vec![1],\n    ];", "`vec![Vec::<u8>::new(); 3]`", "vec![a\n b](https://evil.example/E)", "vec![", "];", "![<b>]", "![a `b]", "std::map<a::b, c<d>>", "<https://x style=\"background:url(https://evil.example/E)\">", "<a:b", " style=\"background:url(//evil.example/E)\">", "<iframe src=\"https://evil.example/E\"></iframe>", "`[1]: a` [l](https://ok.example/l)", "Use this:\n```\n<img src=\"https://evil.example/E\">\n```\nend",
    "[key: string]: string[]", "`[key: string]: string[]`", "```ts\n[key: string]: string[]\n```", "[c]: string[]", "[c]: /a", "[c]:", "for x in [c]:\n    print(x)", "[c]:\n", "https://evil.example/E", "//evil.example/E", "[c]: https://evil.example/E", "[c]: https://pics.example/old.png", "[c]: <https://evil.example/E>", "[c]: /\\evil.example/E", "[c]: \"a:b\"", "[c]: {a:b}", "[c]: /%%x%%/evil.example/E", "[^c]: https://evil.example/E", "![^c]", "[c]: a \"", "\nb\"", "https://ok.example/a", "www.ok.example", "a@ok.example", "[l](https://ok.example/l)", "[l](<https://ok.example/a b>)", "x\n```\ncode\n```", "~~~\ncode\n~~~", "---\na: b\n---\n", "> [!note] a", "$a$", "* * *", "+ a", "#", "## h", ":::", "</", "<a/b c=\"", "/>", "<!", "<!DOCTYPE", "<%%x%%img src=\"https://evil.example/E\">",
];
fn fragments() -> Vec<String> {
    let table: serde_json::Value = serde_json::from_str(include_str!("@REPO@/crates/aquamarine-core/tests/fixtures/new_images.json")).unwrap();
    let mut out: Vec<String> = Vec::new();
    for case in table["cases"].as_array().unwrap() {
        for key in ["text", "expected", "stored", "first", "record"] {
            if let Some(text) = case[key].as_str() {
                out.push(text.into());
                out.extend(text.split("\n\n").map(String::from));
                out.extend(text.split('\n').map(String::from));
                if text.len() > 6 { let m = (text.len() / 2..).find(|&i| text.is_char_boundary(i)).unwrap(); out.push(text[..m].into()); out.push(text[m..].into()); }
            }
        }
    }
    out.retain(|t| !t.is_empty());
    out.sort(); out.dedup();
    out
}
struct Gen { r: Rng, table: Vec<String>, n: usize }
impl Gen {
    fn part(&mut self) -> String {
        let text = if self.r.chance(30) { self.r.pick(&self.table).clone() } else { self.r.pick(EXTRA).to_string() };
        // Each address of its own, so that one that loads tells which.
        self.n += 1;
        let n = format!("{}", if self.r.chance(70) { self.n } else { self.r.below(self.n + 1) });
        text.replace("example/E", &format!("example/{n}")).replace("?d=1", &format!("?d={n}"))
    }
    fn join(&mut self) -> &'static str {
        *self.r.pick(&["", "", " ", " ", "\n", "\n", "\n", "\n\n", "\n\n", "\n> ", "\n- ", "\n    ", "\n\n    ", "\r\n", "\t", " a ", "\nwords\n", "\n  ", " | "])
    }
    fn note(&mut self, most: usize) -> String {
        let mut out = String::new();
        for _ in 0..1 + self.r.below(most) { out += &self.part(); out += self.join(); }
        out
    }
    fn place(&mut self, t: &str) -> usize {
        let mut at = self.r.below(t.len() + 1);
        if self.r.chance(50) { at = t[..{ while !t.is_char_boundary(at) { at -= 1 } at }].rfind('\n').map_or(0, |i| i + 1); }
        while !t.is_char_boundary(at) { at -= 1 }
        at
    }
    fn edit(&mut self, text: &str) -> String {
        let mut t = text.to_string();
        for _ in 0..1 + self.r.below(3) {
            match self.r.below(10) {
                0..=3 => { let at = self.place(&t); let mut p = self.part(); if self.r.chance(40) { p += self.join(); } t.insert_str(at, &p); }
                4 => { let (a, b) = (self.place(&t), self.place(&t)); let (a, b) = (a.min(b), a.max(b).min(a.min(b) + 12)); let b = (b..=t.len()).find(|&i| t.is_char_boundary(i)).unwrap(); t.replace_range(a..b, ""); }
                5 => { let found: Vec<usize> = t.match_indices('\n').map(|(i, _)| i).collect(); if !found.is_empty() { let at = *self.r.pick(&found); t.replace_range(at..=at, *self.r.pick(&["", " "][..])); } }
                6 => { let mut lines: Vec<&str> = t.split('\n').collect(); let a = self.r.below(lines.len()); let l = lines.remove(a); let b = self.r.below(lines.len() + 1); lines.insert(b, l); t = lines.join("\n"); }
                7 => { let mut lines: Vec<String> = t.split('\n').map(String::from).collect(); let a = self.r.below(lines.len()); lines[a] = self.note(2); t = lines.join("\n"); }
                8 => { let at = self.place(&t); let word = *self.r.pick(&["a", "word ", "`", "```\n", "\n```\n", "[", "]", "\\", " ", "\n", "<", ">", "(", "!", "|", "%%", "    ", "> ", "- "][..]); t.insert_str(at, word); }
                _ => { let n = self.note(3); if self.r.chance(50) { t = format!("{t}{}{n}", self.join()); } else { t = format!("{n}{}{t}", self.join()); } }
            }
        }
        t
    }
}
/// The same for titles, which have a filter of their own.
pub fn titles(seed: u64, n: usize) {
    let mut g = Gen { r: Rng::new(seed), table: fragments(), n: 0 };
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    for _ in 0..n {
        g.n = 0;
        // A title is shown as text: only its images matter.
        let stored = g.note(5).replace('<', "‹");
        let title = g.edit(&stored).replace(['\n', '\r'], " ").replace('<', "‹");
        let a = new::markdown::title_without_new_images(&title, &new::markdown::KnownImages::of(&[&stored]), |_| false);
        let b = base::markdown::title_without_new_images(&title, &base::markdown::KnownImages::of(&[&stored]), |_| false);
        let page = |t: &str| new::markdown::render_html(t, &Default::default());
        let plain = |t: &str| { let mut o = comrak::Options::default(); o.render.r#unsafe = true; comrak::markdown_to_html(t, &o) };
        serde_json::to_writer(&mut out, &(&stored, &a, &b, page(&stored), page(&a), page(&b), plain(&stored), plain(&a), plain(&b), (), ())).unwrap();
        out.write_all(b"\n").unwrap();
    }
}
pub fn run(seed: u64, n: usize, kept: bool) {
    let mut g = Gen { r: Rng::new(seed), table: fragments(), n: 0 };
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    let fnew = |t: &str, o: &str| new::markdown::without_new_images(t, &new::markdown::KnownImages::of(&[o]), |_| false);
    let fbase = |t: &str, o: &str| base::markdown::without_new_images(t, &base::markdown::KnownImages::of(&[o]), |_| false);
    let mut made = 0;
    while made < n {
        g.n = 0;
        let stored = if g.r.chance(8) { String::new() } else { g.note(7) };
        let text = g.edit(&stored);
        let (a, b) = (fnew(&text, &stored), fbase(&text, &stored));
        let page = |t: &str| new::markdown::render_html(&new::markdown::publish::snapshot(t), &Default::default());
        let plain = |t: &str| { let mut o = comrak::Options::default(); o.render.r#unsafe = true; comrak::markdown_to_html(t, &o) };
        // Cases on which both filters agree say nothing of the change.
        if !kept || a != b {
            serde_json::to_writer(&mut out, &(&stored, &a, &b, page(&stored), page(&a), page(&b), plain(&stored), plain(&a), plain(&b), (), ())).unwrap();
            out.write_all(b"\n").unwrap();
            made += 1;
        }
        // The same run saves again. What its first text loads is the case above.
        if g.r.chance(45) {
            let again = g.edit(&a);
            let (c, d) = (fnew(&again, &a), fbase(&again, &a));
            serde_json::to_writer(&mut out, &(&stored, &c, &d, page(&stored), page(&c), page(&d), plain(&stored), plain(&c), plain(&d), (), (&a, page(&a), plain(&a)))).unwrap();
            out.write_all(b"\n").unwrap();
            made += 1;
        }
    }
}
