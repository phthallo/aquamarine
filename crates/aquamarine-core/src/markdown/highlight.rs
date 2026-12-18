//! Token kinds for fenced code blocks, shared by the app (through wasm) and
//! published pages, so both colour the same words. Each language is a table
//! of comment markers, string quotes and keywords read by one scanner; it
//! finds comments, strings, numbers and keywords and leaves the rest plain.

use std::ops::Range;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodeToken {
    Keyword,
    String,
    Comment,
    Number,
}

impl CodeToken {
    /// The class a token's `<span>` carries.
    pub fn class(self) -> &'static str {
        match self {
            CodeToken::Keyword => "tok-keyword",
            CodeToken::String => "tok-string",
            CodeToken::Comment => "tok-comment",
            CodeToken::Number => "tok-number",
        }
    }

    /// The number wasm hands to the app (`code_highlight.ts` KINDS).
    pub fn index(self) -> u32 {
        match self {
            CodeToken::Keyword => 0,
            CodeToken::String => 1,
            CodeToken::Comment => 2,
            CodeToken::Number => 3,
        }
    }
}

struct Quote {
    open: &'static str,
    close: &'static str,
    /// May run past the end of a line.
    multiline: bool,
    /// A backslash escapes the next character.
    escapes: bool,
}

const fn q(open: &'static str, close: &'static str, multiline: bool, escapes: bool) -> Quote {
    Quote {
        open,
        close,
        multiline,
        escapes,
    }
}

struct Lang {
    line: &'static [&'static str],
    block: &'static [(&'static str, &'static str)],
    /// Longest first where one opens another (`"""` before `"`).
    quotes: &'static [Quote],
    keywords: &'static [&'static str],
    /// Keywords match in any case (SQL).
    any_case: bool,
    /// A line comment opens only at a line start or after a space (shell `$#`).
    comment_after_space: bool,
    /// `'a` is a lifetime unless it closes as a character (`'a'`, `'\n'`).
    lifetimes: bool,
}

const C_QUOTES: &[Quote] = &[q("\"", "\"", false, true), q("'", "'", false, true)];

const JS_KEYWORDS: &[&str] = &[
    "abstract",
    "as",
    "async",
    "await",
    "break",
    "case",
    "catch",
    "class",
    "const",
    "continue",
    "declare",
    "default",
    "delete",
    "do",
    "else",
    "enum",
    "export",
    "extends",
    "false",
    "finally",
    "for",
    "from",
    "function",
    "if",
    "implements",
    "import",
    "in",
    "instanceof",
    "interface",
    "let",
    "new",
    "null",
    "of",
    "private",
    "protected",
    "public",
    "readonly",
    "return",
    "static",
    "super",
    "switch",
    "this",
    "throw",
    "true",
    "try",
    "type",
    "typeof",
    "undefined",
    "var",
    "void",
    "while",
    "yield",
];

const JS: Lang = Lang {
    line: &["//"],
    block: &[("/*", "*/")],
    quotes: &[
        q("\"", "\"", false, true),
        q("'", "'", false, true),
        q("`", "`", true, true),
    ],
    keywords: JS_KEYWORDS,
    any_case: false,
    comment_after_space: false,
    lifetimes: false,
};

const RUST: Lang = Lang {
    line: &["//"],
    block: &[("/*", "*/")],
    quotes: &[q("\"", "\"", true, true), q("'", "'", false, true)],
    keywords: &[
        "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum",
        "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move",
        "mut", "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait",
        "true", "type", "unsafe", "use", "where", "while",
    ],
    any_case: false,
    comment_after_space: false,
    lifetimes: true,
};

const PYTHON: Lang = Lang {
    line: &["#"],
    block: &[],
    quotes: &[
        q("\"\"\"", "\"\"\"", true, true),
        q("'''", "'''", true, true),
        q("\"", "\"", false, true),
        q("'", "'", false, true),
    ],
    keywords: &[
        "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del",
        "elif", "else", "except", "False", "finally", "for", "from", "global", "if", "import",
        "in", "is", "lambda", "None", "nonlocal", "not", "or", "pass", "raise", "return", "True",
        "try", "while", "with", "yield",
    ],
    any_case: false,
    comment_after_space: false,
    lifetimes: false,
};

const GO: Lang = Lang {
    line: &["//"],
    block: &[("/*", "*/")],
    quotes: &[
        q("\"", "\"", false, true),
        q("'", "'", false, true),
        q("`", "`", true, false),
    ],
    keywords: &[
        "break",
        "case",
        "chan",
        "const",
        "continue",
        "default",
        "defer",
        "else",
        "fallthrough",
        "false",
        "for",
        "func",
        "go",
        "goto",
        "if",
        "import",
        "interface",
        "map",
        "nil",
        "package",
        "range",
        "return",
        "select",
        "struct",
        "switch",
        "true",
        "type",
        "var",
    ],
    any_case: false,
    comment_after_space: false,
    lifetimes: false,
};

const RUBY: Lang = Lang {
    line: &["#"],
    block: &[],
    quotes: C_QUOTES,
    keywords: &[
        "alias", "and", "begin", "break", "case", "class", "def", "defined?", "do", "else",
        "elsif", "end", "ensure", "false", "for", "if", "in", "module", "next", "nil", "not", "or",
        "redo", "rescue", "retry", "return", "self", "super", "then", "true", "undef", "unless",
        "until", "when", "while", "yield",
    ],
    any_case: false,
    comment_after_space: false,
    lifetimes: false,
};

const SHELL: Lang = Lang {
    line: &["#"],
    block: &[],
    quotes: &[q("\"", "\"", true, true), q("'", "'", true, false)],
    keywords: &[
        "case", "do", "done", "elif", "else", "esac", "export", "fi", "for", "function", "if",
        "in", "local", "return", "then", "until", "while",
    ],
    any_case: false,
    comment_after_space: true,
    lifetimes: false,
};

const SQL: Lang = Lang {
    line: &["--"],
    block: &[("/*", "*/")],
    quotes: &[q("'", "'", true, false), q("\"", "\"", false, false)],
    keywords: &[
        "add",
        "alter",
        "and",
        "as",
        "asc",
        "begin",
        "between",
        "by",
        "case",
        "commit",
        "create",
        "delete",
        "desc",
        "distinct",
        "drop",
        "else",
        "end",
        "exists",
        "false",
        "from",
        "group",
        "having",
        "if",
        "in",
        "index",
        "insert",
        "into",
        "is",
        "join",
        "key",
        "left",
        "like",
        "limit",
        "not",
        "null",
        "on",
        "or",
        "order",
        "outer",
        "primary",
        "references",
        "returning",
        "right",
        "select",
        "set",
        "table",
        "then",
        "true",
        "union",
        "update",
        "values",
        "when",
        "where",
        "with",
    ],
    any_case: true,
    comment_after_space: false,
    lifetimes: false,
};

const CSS: Lang = Lang {
    line: &[],
    block: &[("/*", "*/")],
    quotes: C_QUOTES,
    keywords: &["!important"],
    any_case: false,
    comment_after_space: false,
    lifetimes: false,
};

const JSON: Lang = Lang {
    line: &[],
    block: &[],
    quotes: &[q("\"", "\"", false, true)],
    keywords: &["false", "null", "true"],
    any_case: false,
    comment_after_space: false,
    lifetimes: false,
};

const YAML: Lang = Lang {
    line: &["#"],
    block: &[],
    quotes: &[q("\"", "\"", false, true), q("'", "'", false, false)],
    keywords: &["false", "no", "null", "true", "yes"],
    any_case: false,
    comment_after_space: true,
    lifetimes: false,
};

const TOML: Lang = Lang {
    line: &["#"],
    block: &[],
    quotes: &[
        q("\"\"\"", "\"\"\"", true, true),
        q("'''", "'''", true, false),
        q("\"", "\"", false, true),
        q("'", "'", false, false),
    ],
    keywords: &["false", "true"],
    any_case: false,
    comment_after_space: false,
    lifetimes: false,
};

const C_LIKE: Lang = Lang {
    line: &["//"],
    block: &[("/*", "*/")],
    quotes: C_QUOTES,
    keywords: &[
        "abstract",
        "auto",
        "bool",
        "break",
        "case",
        "catch",
        "char",
        "class",
        "const",
        "continue",
        "default",
        "delete",
        "do",
        "double",
        "else",
        "enum",
        "extends",
        "extern",
        "false",
        "final",
        "float",
        "for",
        "goto",
        "if",
        "implements",
        "import",
        "include",
        "int",
        "interface",
        "long",
        "namespace",
        "new",
        "null",
        "nullptr",
        "package",
        "private",
        "protected",
        "public",
        "return",
        "short",
        "signed",
        "sizeof",
        "static",
        "struct",
        "super",
        "switch",
        "template",
        "this",
        "throw",
        "throws",
        "true",
        "try",
        "typedef",
        "union",
        "unsigned",
        "using",
        "var",
        "virtual",
        "void",
        "volatile",
        "while",
    ],
    any_case: false,
    comment_after_space: false,
    lifetimes: false,
};

/// The table for a fence's language name, case ignored; None for any other.
fn language(name: &str) -> Option<&'static Lang> {
    Some(match name.to_ascii_lowercase().as_str() {
        "js" | "javascript" | "jsx" | "mjs" | "cjs" | "ts" | "typescript" | "tsx" => &JS,
        "rs" | "rust" => &RUST,
        "py" | "python" => &PYTHON,
        "go" | "golang" => &GO,
        "rb" | "ruby" => &RUBY,
        "sh" | "bash" | "shell" | "zsh" | "console" => &SHELL,
        "sql" | "postgres" | "postgresql" | "sqlite" => &SQL,
        "css" => &CSS,
        "json" | "jsonc" => &JSON,
        "yaml" | "yml" => &YAML,
        "toml" => &TOML,
        "c" | "h" | "cpp" | "c++" | "cc" | "hpp" | "java" | "cs" | "csharp" | "kotlin" | "kt"
        | "swift" => &C_LIKE,
        _ => return None,
    })
}

/// The language a fence's info string names: its first word.
pub fn fence_language(info: &str) -> &str {
    info.split_whitespace().next().unwrap_or("")
}

/// Whether [`code_tokens`] knows `lang`.
pub fn known_language(lang: &str) -> bool {
    language(lang).is_some()
}

fn word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// The coloured runs of `code` written in `lang`, in order and apart, as
/// byte ranges. Empty for a language it does not know.
pub fn code_tokens(lang: &str, code: &str) -> Vec<(Range<usize>, CodeToken)> {
    let Some(lang) = language(lang) else {
        return Vec::new();
    };
    let bytes = code.as_bytes();
    let rest = |i: usize| &code[i..];
    let line_end = |i: usize| code[i..].find('\n').map_or(code.len(), |n| i + n);
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        let after_space = i == 0 || bytes[i - 1].is_ascii_whitespace();
        if let Some(&(open, close)) = lang
            .block
            .iter()
            .find(|(open, _)| rest(i).starts_with(open))
        {
            let from = i + open.len();
            let end = code[from..]
                .find(close)
                .map_or(code.len(), |n| from + n + close.len());
            out.push((i..end, CodeToken::Comment));
            i = end;
            continue;
        }
        if lang.line.iter().any(|m| rest(i).starts_with(m))
            && (!lang.comment_after_space || after_space)
        {
            let end = line_end(i);
            out.push((i..end, CodeToken::Comment));
            i = end;
            continue;
        }
        if let Some(quote) = lang.quotes.iter().find(|q| rest(i).starts_with(q.open)) {
            if lang.lifetimes && quote.open == "'" && !char_literal(rest(i)) {
                i += 1;
                continue;
            }
            let end = string_end(code, i + quote.open.len(), quote);
            out.push((i..end, CodeToken::String));
            i = end;
            continue;
        }
        let word_start = i == 0 || !word_byte(bytes[i - 1]);
        if b.is_ascii_digit() && word_start {
            let mut end = i + 1;
            while end < bytes.len()
                && (word_byte(bytes[end])
                    || (bytes[end] == b'.' && bytes.get(end + 1).is_some_and(u8::is_ascii_digit)))
            {
                end += 1;
            }
            out.push((i..end, CodeToken::Number));
            i = end;
            continue;
        }
        let bang = b == b'!' && lang.keywords.iter().any(|k| k.starts_with('!'));
        if (b.is_ascii_alphabetic() || b == b'_' || bang) && word_start {
            let mut end = i + 1;
            while end < bytes.len() && (word_byte(bytes[end]) || bytes[end] == b'?') {
                end += 1;
            }
            let word = &code[i..end];
            // `defined?` keeps its question mark; `x?` in other languages drops it.
            let word = if lang.keywords.contains(&word) {
                word
            } else {
                word.trim_end_matches('?')
            };
            let end = i + word.len();
            let hit = if lang.any_case {
                lang.keywords.iter().any(|k| k.eq_ignore_ascii_case(word))
            } else {
                lang.keywords.contains(&word)
            };
            if hit {
                out.push((i..end, CodeToken::Keyword));
            }
            i = end.max(i + 1);
            continue;
        }
        i += code[i..].chars().next().map_or(1, char::len_utf8);
    }
    out
}

/// `'x'`, `'\n'` or `'\u{1F600}'` at the start of `s`, as opposed to a
/// lifetime such as `'a`.
fn char_literal(s: &str) -> bool {
    let mut chars = s.chars().skip(1);
    match chars.next() {
        Some('\\') => true,
        Some(_) => chars.next() == Some('\''),
        None => false,
    }
}

/// Where a string that opened before `from` ends: after its closing quote,
/// at the end of the line for a one-line string, or at the end of the code.
fn string_end(code: &str, from: usize, quote: &Quote) -> usize {
    let bytes = code.as_bytes();
    let mut i = from;
    while i < bytes.len() {
        if quote.escapes && bytes[i] == b'\\' {
            i += 2;
            continue;
        }
        if !quote.multiline && bytes[i] == b'\n' {
            return i;
        }
        if bytes[i..].starts_with(quote.close.as_bytes()) {
            return i + quote.close.len();
        }
        i += 1;
    }
    code.len()
}

/// `code` as HTML: escaped, each token in a `<span class="tok-…">`.
pub fn code_html(lang: &str, code: &str, mut escape: impl FnMut(&mut String, &str)) -> String {
    let mut out = String::with_capacity(code.len() + code.len() / 4);
    let mut at = 0;
    for (range, kind) in code_tokens(lang, code) {
        escape(&mut out, &code[at..range.start]);
        out.push_str("<span class=\"");
        out.push_str(kind.class());
        out.push_str("\">");
        escape(&mut out, &code[range.clone()]);
        out.push_str("</span>");
        at = range.end;
    }
    escape(&mut out, &code[at..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(lang: &str, code: &str) -> Vec<(&'static str, String)> {
        code_tokens(lang, code)
            .into_iter()
            .map(|(r, k)| (k.class(), code[r].to_string()))
            .collect()
    }

    fn pairs(list: &[(&'static str, &str)]) -> Vec<(&'static str, String)> {
        list.iter().map(|(k, s)| (*k, s.to_string())).collect()
    }

    #[test]
    fn colours_keywords_strings_comments_and_numbers_in_typescript() {
        assert_eq!(
            kinds("ts", "const a = \"x\"; // note\nreturn 42;"),
            pairs(&[
                ("tok-keyword", "const"),
                ("tok-string", "\"x\""),
                ("tok-comment", "// note"),
                ("tok-keyword", "return"),
                ("tok-number", "42"),
            ])
        );
    }

    /// Language, code, and the (class, text) of each token.
    type Case<'a> = (&'a str, &'a str, &'a [(&'a str, &'a str)]);

    #[test]
    fn reads_each_language_by_its_own_rules() {
        let cases: &[Case] = &[
            (
                "rust",
                "fn f<'a>(x: &'a str) -> char { 'x' }",
                &[("tok-keyword", "fn"), ("tok-string", "'x'")],
            ),
            (
                "rust",
                "let c = '\\n';",
                &[("tok-keyword", "let"), ("tok-string", "'\\n'")],
            ),
            (
                "python",
                "def f():\n    \"\"\"Doc\n    more\"\"\"\n    return None # done",
                &[
                    ("tok-keyword", "def"),
                    ("tok-string", "\"\"\"Doc\n    more\"\"\""),
                    ("tok-keyword", "return"),
                    ("tok-keyword", "None"),
                    ("tok-comment", "# done"),
                ],
            ),
            ("sh", "echo $# # count", &[("tok-comment", "# count")]),
            (
                "sql",
                "SELECT * FROM t -- all",
                &[
                    ("tok-keyword", "SELECT"),
                    ("tok-keyword", "FROM"),
                    ("tok-comment", "-- all"),
                ],
            ),
            (
                "json",
                "{\"a\": [1.5, true, null]}",
                &[
                    ("tok-string", "\"a\""),
                    ("tok-number", "1.5"),
                    ("tok-keyword", "true"),
                    ("tok-keyword", "null"),
                ],
            ),
            ("go", "x := `raw\\n`", &[("tok-string", "`raw\\n`")]),
            (
                "js",
                "if (!true) {}",
                &[("tok-keyword", "if"), ("tok-keyword", "true")],
            ),
            (
                "ruby",
                "if defined?(x) then end",
                &[
                    ("tok-keyword", "if"),
                    ("tok-keyword", "defined?"),
                    ("tok-keyword", "then"),
                    ("tok-keyword", "end"),
                ],
            ),
            (
                "css",
                "a { color: red !important; } /* x */",
                &[("tok-keyword", "!important"), ("tok-comment", "/* x */")],
            ),
            (
                "yaml",
                "on: yes # comment\nurl: http://x#y",
                &[("tok-keyword", "yes"), ("tok-comment", "# comment")],
            ),
        ];
        for (lang, code, want) in cases {
            assert_eq!(kinds(lang, code), pairs(want), "{lang}: {code}");
        }
    }

    #[test]
    fn leaves_words_inside_identifiers_and_numbers_after_letters_plain() {
        assert_eq!(
            kinds("js", "forEach(x1); format"),
            Vec::<(&str, String)>::new()
        );
    }

    #[test]
    fn ends_an_unclosed_string_at_the_line_and_an_unclosed_comment_at_the_end() {
        assert_eq!(
            kinds("js", "'open\nlet x /* never"),
            pairs(&[
                ("tok-string", "'open"),
                ("tok-keyword", "let"),
                ("tok-comment", "/* never")
            ])
        );
    }

    #[test]
    fn keeps_ranges_on_character_boundaries_with_text_outside_ascii() {
        let code = "let é = \"ü\"; // ✓ done";
        let tokens = code_tokens("rust", code);
        for (r, _) in &tokens {
            assert!(code.is_char_boundary(r.start) && code.is_char_boundary(r.end));
        }
        assert_eq!(
            kinds("rust", code),
            pairs(&[
                ("tok-keyword", "let"),
                ("tok-string", "\"ü\""),
                ("tok-comment", "// ✓ done")
            ])
        );
    }

    #[test]
    fn colours_nothing_in_a_language_it_does_not_know() {
        assert!(code_tokens("brainfuck", "let x = 1").is_empty());
        assert!(code_tokens("", "let x = 1").is_empty());
        assert!(known_language("TS") && !known_language("text"));
    }

    #[test]
    fn writes_escaped_html_with_a_span_per_token() {
        let html = code_html("js", "if (a < 1) \"<b>\"", |out, s| {
            out.push_str(
                &s.replace('&', "&amp;")
                    .replace('<', "&lt;")
                    .replace('>', "&gt;"),
            );
        });
        assert_eq!(
            html,
            "<span class=\"tok-keyword\">if</span> (a &lt; <span class=\"tok-number\">1</span>) <span class=\"tok-string\">\"&lt;b&gt;\"</span>"
        );
    }
}
