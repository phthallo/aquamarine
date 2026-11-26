//! The part of YAML a note's frontmatter uses, read the way Rails reads it
//! (`YAML.safe_load` with Date and Time allowed, which is Psych and YAML
//! 1.1): block mappings and sequences, flow sequences and mappings, quoted,
//! plain and block scalars, comments. Plain scalars are typed as Psych types
//! them. What Psych refuses (aliases, symbols, unknown tags, a value after a
//! mapping on one line) is `None`, as Rails rescues `Psych::Exception` to an
//! empty hash. Anything else outside this subset is also `None`.
use chrono::{FixedOffset, Local, NaiveDate, NaiveDateTime, TimeZone};

#[derive(Debug, Clone, PartialEq)]
pub enum Yaml {
    Null,
    Bool(bool),
    /// Digits as Ruby prints the Integer.
    Int(String),
    Float(f64),
    Str(String),
    /// Ruby's `Date#to_s` and `Time#to_s`.
    Date(String),
    Time(String),
    Seq(Vec<Yaml>),
    Map(Vec<(Yaml, Yaml)>),
}

impl Yaml {
    /// Ruby's `to_s`.
    pub fn to_ruby_s(&self) -> String {
        match self {
            Yaml::Null => String::new(),
            Yaml::Str(s) | Yaml::Int(s) | Yaml::Date(s) | Yaml::Time(s) => s.clone(),
            _ => self.inspect(),
        }
    }

    /// Ruby 3.4's `inspect`.
    fn inspect(&self) -> String {
        match self {
            Yaml::Null => "nil".into(),
            Yaml::Bool(b) => b.to_string(),
            Yaml::Int(s) => s.clone(),
            Yaml::Float(f) => float_to_s(*f),
            Yaml::Str(s) => inspect_str(s),
            Yaml::Date(s) => format!("#<Date: {s}>"),
            Yaml::Time(s) => s.clone(),
            Yaml::Seq(items) => format!(
                "[{}]",
                items
                    .iter()
                    .map(Yaml::inspect)
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            Yaml::Map(pairs) => format!(
                "{{{}}}",
                pairs
                    .iter()
                    .map(|(k, v)| format!("{} => {}", k.inspect(), v.inspect()))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
        }
    }

    /// Ruby truthiness.
    pub fn truthy(&self) -> bool {
        !matches!(self, Yaml::Null | Yaml::Bool(false))
    }

    /// The value under a string key; the last one when a key repeats.
    pub fn get(&self, key: &str) -> Option<&Yaml> {
        let Yaml::Map(pairs) = self else { return None };
        pairs
            .iter()
            .rev()
            .find(|(k, _)| matches!(k, Yaml::Str(s) if s == key))
            .map(|(_, v)| v)
    }
}

fn inspect_str(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            '\r' => out.push_str("\\r"),
            '\u{1b}' => out.push_str("\\e"),
            '#' => out.push('#'),
            c if (c as u32) < 0x20 || c == '\u{7f}' => {
                out.push_str(&format!("\\x{:02X}", c as u32))
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Ruby's `Float#to_s`.
pub fn float_to_s(f: f64) -> String {
    if f.is_nan() {
        return "NaN".into();
    }
    if f.is_infinite() {
        return if f > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    let sci = format!("{f:e}");
    let (mantissa, exp) = sci.split_once('e').unwrap_or((&sci, "0"));
    let exp: i32 = exp.parse().unwrap_or(0);
    let negative = mantissa.starts_with('-');
    let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
    let sign = if negative { "-" } else { "" };
    if (-4..=14).contains(&exp) {
        let point = exp + 1;
        let (int, frac) = if point <= 0 {
            (
                "0".to_string(),
                format!("{}{digits}", "0".repeat((-point) as usize)),
            )
        } else if point as usize >= digits.len() {
            (
                format!("{digits}{}", "0".repeat(point as usize - digits.len())),
                String::new(),
            )
        } else {
            (
                digits[..point as usize].to_string(),
                digits[point as usize..].to_string(),
            )
        };
        let frac = if frac.is_empty() { "0".into() } else { frac };
        format!("{sign}{int}.{frac}")
    } else {
        let (first, rest) = digits.split_at(1);
        let rest = if rest.is_empty() { "0" } else { rest };
        let esign = if exp < 0 { '-' } else { '+' };
        format!("{sign}{first}.{rest}e{esign}{:02}", exp.abs())
    }
}

/// The document, or `None` where Psych raises or the text is outside the
/// subset.
pub fn load(text: &str) -> Option<Yaml> {
    let mut lines = Vec::new();
    for raw in text.split('\n') {
        let raw = raw.strip_suffix('\r').unwrap_or(raw);
        let body = raw.trim_start_matches(' ');
        if body.starts_with('\t') && !body.trim().is_empty() {
            return None;
        }
        lines.push(Line {
            indent: raw.len() - body.len(),
            text: body.to_string(),
        });
    }
    let mut parser = Parser {
        lines,
        at: 0,
        depth: 0,
    };
    parser.skip_blank();
    if parser.at >= parser.lines.len() {
        return Some(Yaml::Null);
    }
    let first = &parser.lines[parser.at];
    if first.text == "---" || first.text.starts_with("--- ") || first.text.starts_with("...") {
        return None;
    }
    let indent = first.indent;
    let value = parser.block(indent)?;
    parser.skip_blank();
    (parser.at >= parser.lines.len()).then_some(value)
}

struct Line {
    indent: usize,
    text: String,
}

/// Nesting past this is refused. The parser recurses once per level, and a
/// stack overflow would abort the server.
const MAX_DEPTH: usize = 64;

struct Parser {
    lines: Vec<Line>,
    at: usize,
    depth: usize,
}

impl Parser {
    fn skip_blank(&mut self) {
        while self.at < self.lines.len() {
            let t = self.lines[self.at].text.trim();
            if t.is_empty() || t.starts_with('#') {
                self.at += 1;
            } else {
                break;
            }
        }
    }

    /// A block node whose first line is at `indent`.
    fn block(&mut self, indent: usize) -> Option<Yaml> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return None;
        }
        let node = self.block_here(indent);
        self.depth -= 1;
        node
    }

    fn block_here(&mut self, indent: usize) -> Option<Yaml> {
        self.skip_blank();
        let line = &self.lines[self.at];
        if is_seq_entry(&line.text) {
            self.sequence(indent)
        } else if split_key(&line.text).is_some() {
            self.mapping(indent)
        } else {
            let text = line.text.clone();
            self.at += 1;
            let value = self.inline(&text, indent)?;
            Some(value)
        }
    }

    fn sequence(&mut self, indent: usize) -> Option<Yaml> {
        let mut items = Vec::new();
        loop {
            self.skip_blank();
            let Some(line) = self.lines.get(self.at) else {
                break;
            };
            if line.indent != indent || !is_seq_entry(&line.text) {
                if line.indent > indent {
                    return None;
                }
                break;
            }
            let rest = line.text[1..].trim_start_matches(' ').to_string();
            let inner_indent = indent + (line.text.len() - rest.len());
            if rest.is_empty() || rest.starts_with('#') {
                self.at += 1;
                self.skip_blank();
                match self.lines.get(self.at) {
                    Some(next) if next.indent > indent => {
                        let i = next.indent;
                        items.push(self.block(i)?);
                    }
                    _ => items.push(Yaml::Null),
                }
            } else if is_seq_entry(&rest) || split_key(&rest).is_some() {
                // A nested node starting on the entry's own line.
                self.lines[self.at] = Line {
                    indent: inner_indent,
                    text: rest,
                };
                items.push(self.block(inner_indent)?);
            } else {
                self.at += 1;
                items.push(self.inline(&rest, indent)?);
            }
        }
        Some(Yaml::Seq(items))
    }

    fn mapping(&mut self, indent: usize) -> Option<Yaml> {
        let mut pairs = Vec::new();
        loop {
            self.skip_blank();
            let Some(line) = self.lines.get(self.at) else {
                break;
            };
            if line.indent < indent {
                break;
            }
            if line.indent > indent {
                return None;
            }
            let (key, rest) = split_key(&line.text)?;
            let key = scalar_key(&key)?;
            let rest = rest.to_string();
            self.at += 1;
            let value = if rest.is_empty() || rest.starts_with('#') {
                self.skip_blank();
                match self.lines.get(self.at) {
                    Some(next) if next.indent > indent => {
                        let i = next.indent;
                        self.block(i)?
                    }
                    // A sequence may sit at its key's own indent.
                    Some(next) if next.indent == indent && is_seq_entry(&next.text) => {
                        self.sequence(indent)?
                    }
                    _ => Yaml::Null,
                }
            } else {
                self.inline(&rest, indent)?
            };
            pairs.push((key, value));
        }
        Some(Yaml::Map(pairs))
    }

    /// A value written after `key:` or `- `, with any continuation lines
    /// indented past `parent`.
    fn inline(&mut self, text: &str, parent: usize) -> Option<Yaml> {
        let text = strip_anchor(text)?;
        let first = text.chars().next()?;
        match first {
            '|' | '>' => {
                let header = strip_comment(&text[1..]);
                let header = header.trim();
                if !header.chars().all(|c| matches!(c, '-' | '+')) || header.len() > 1 {
                    return None;
                }
                Some(Yaml::Str(self.block_scalar(first == '>', header, parent)))
            }
            '[' | '{' => {
                let mut source = text.to_string();
                while !balanced(&source)? {
                    let next = self.lines.get(self.at)?;
                    source.push(' ');
                    source.push_str(next.text.trim());
                    self.at += 1;
                }
                let mut flow = Flow {
                    chars: source.chars().collect(),
                    at: 0,
                    depth: self.depth,
                };
                let value = flow.node()?;
                flow.space();
                let rest: String = flow.chars[flow.at..].iter().collect();
                strip_comment(&rest).trim().is_empty().then_some(value)
            }
            '"' | '\'' => {
                let (value, rest) = quoted(text)?;
                strip_comment(rest)
                    .trim()
                    .is_empty()
                    .then_some(Yaml::Str(value))
            }
            '*' | '@' | '`' | '%' | ']' | '}' | '!' => None,
            _ => {
                let mut value = strip_comment(text).trim().to_string();
                if is_seq_entry(&value) || value.contains(": ") || value.ends_with(':') {
                    return None;
                }
                while let Some(next) = self.lines.get(self.at) {
                    let t = next.text.trim();
                    if next.indent <= parent || t.is_empty() || t.starts_with('#') {
                        break;
                    }
                    if t.contains(": ") || t.ends_with(':') {
                        return None;
                    }
                    value.push(' ');
                    value.push_str(strip_comment(t).trim());
                    self.at += 1;
                }
                plain(&value)
            }
        }
    }

    fn block_scalar(&mut self, folded: bool, chomp: &str, parent: usize) -> String {
        let mut taken: Vec<String> = Vec::new();
        let mut indent = None;
        while let Some(line) = self.lines.get(self.at) {
            if line.text.trim().is_empty() {
                taken.push(String::new());
                self.at += 1;
                continue;
            }
            let i = *indent.get_or_insert(line.indent);
            if line.indent < i || line.indent <= parent {
                break;
            }
            taken.push(format!("{}{}", " ".repeat(line.indent - i), line.text));
            self.at += 1;
        }
        let content_end = taken
            .iter()
            .rposition(|l| !l.is_empty())
            .map_or(0, |p| p + 1);
        let trailing = taken.len() - content_end;
        let lines = &taken[..content_end];
        let mut out = String::new();
        for (n, line) in lines.iter().enumerate() {
            if n > 0 {
                let prev = &lines[n - 1];
                if !folded || line.is_empty() || line.starts_with(' ') || prev.starts_with(' ') {
                    if !(folded && prev.is_empty() && !line.is_empty()) {
                        out.push('\n');
                    }
                } else if !prev.is_empty() {
                    out.push(' ');
                }
            }
            out.push_str(line);
        }
        match chomp {
            "-" => {}
            "+" if !lines.is_empty() => out.push_str(&"\n".repeat(1 + trailing)),
            _ if !lines.is_empty() => out.push('\n'),
            _ => {}
        }
        out
    }
}

fn is_seq_entry(text: &str) -> bool {
    text == "-" || text.starts_with("- ")
}

/// `key: rest` or `key:`; the key may be quoted.
fn split_key(text: &str) -> Option<(String, &str)> {
    if text.starts_with('"') || text.starts_with('\'') {
        let (_, rest) = quoted(text)?;
        let consumed = text.len() - rest.len();
        let rest = rest.trim_start_matches(' ');
        let after = rest.strip_prefix(':')?;
        if !(after.is_empty() || after.starts_with(' ')) {
            return None;
        }
        return Some((text[..consumed].to_string(), after.trim()));
    }
    if text.starts_with(['[', '{', '#', '|', '>', '*', '&', '!', '%', '@', '`'])
        || is_seq_entry(text)
    {
        return None;
    }
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'#' && i > 0 && bytes[i - 1] == b' ' {
            return None;
        }
        if bytes[i] == b':' && (i + 1 == bytes.len() || bytes[i + 1] == b' ') {
            let key = text[..i].trim_end();
            return (!key.is_empty()).then(|| (key.to_string(), text[i + 1..].trim()));
        }
        i += 1;
    }
    None
}

fn scalar_key(key: &str) -> Option<Yaml> {
    if key.starts_with('"') || key.starts_with('\'') {
        return quoted(key).map(|(s, _)| Yaml::Str(s));
    }
    plain(key)
}

/// The value after an `&anchor`; anchors are allowed, aliases to them are
/// not.
fn strip_anchor(text: &str) -> Option<&str> {
    let text = match text.strip_prefix('&') {
        Some(rest) => rest[rest.find(' ').unwrap_or(rest.len())..].trim_start(),
        None => text,
    };
    (!text.is_empty()).then_some(text)
}

/// The text before a ` #` comment.
fn strip_comment(text: &str) -> &str {
    if text.starts_with('#') {
        return "";
    }
    match text.find(" #") {
        Some(i) => &text[..i],
        None => text,
    }
}

/// A quoted scalar at the start of `text`, and what follows it.
fn quoted(text: &str) -> Option<(String, &str)> {
    let mut chars = text.char_indices();
    let (_, quote) = chars.next()?;
    let mut out = String::new();
    while let Some((i, c)) = chars.next() {
        if quote == '\'' {
            if c == '\'' {
                if text[i + 1..].starts_with('\'') {
                    out.push('\'');
                    chars.next();
                    continue;
                }
                return Some((out, &text[i + 1..]));
            }
            out.push(c);
            continue;
        }
        match c {
            '"' => return Some((out, &text[i + 1..])),
            '\\' => {
                let (_, e) = chars.next()?;
                match e {
                    'n' => out.push('\n'),
                    't' | '\t' => out.push('\t'),
                    'r' => out.push('\r'),
                    '0' => out.push('\0'),
                    'a' => out.push('\u{7}'),
                    'b' => out.push('\u{8}'),
                    'e' => out.push('\u{1b}'),
                    'f' => out.push('\u{c}'),
                    'v' => out.push('\u{b}'),
                    ' ' => out.push(' '),
                    '/' => out.push('/'),
                    '"' => out.push('"'),
                    '\\' => out.push('\\'),
                    'N' => out.push('\u{85}'),
                    '_' => out.push('\u{a0}'),
                    'x' | 'u' | 'U' => {
                        let n = match e {
                            'x' => 2,
                            'u' => 4,
                            _ => 8,
                        };
                        let hex: String = (0..n)
                            .filter_map(|_| chars.next().map(|(_, h)| h))
                            .collect();
                        out.push(char::from_u32(u32::from_str_radix(&hex, 16).ok()?)?);
                    }
                    _ => return None,
                }
            }
            c => out.push(c),
        }
    }
    None
}

/// Whether every bracket opened outside quotes is closed; `None` when one
/// closes that was not opened.
fn balanced(text: &str) -> Option<bool> {
    let mut depth = 0i32;
    let mut quote: Option<char> = None;
    for c in text.chars() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some(_), _) => {}
            (None, '"' | '\'') => quote = Some(c),
            (None, '[' | '{') => depth += 1,
            (None, ']' | '}') => {
                depth -= 1;
                if depth < 0 {
                    return None;
                }
            }
            _ => {}
        }
    }
    Some(depth == 0 && quote.is_none())
}

struct Flow {
    chars: Vec<char>,
    at: usize,
    depth: usize,
}

impl Flow {
    fn space(&mut self) {
        while self.chars.get(self.at).is_some_and(|c| *c == ' ') {
            self.at += 1;
        }
    }

    fn node(&mut self) -> Option<Yaml> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return None;
        }
        let node = self.node_here();
        self.depth -= 1;
        node
    }

    fn node_here(&mut self) -> Option<Yaml> {
        self.space();
        match self.chars.get(self.at)? {
            '[' => {
                self.at += 1;
                let mut items = Vec::new();
                loop {
                    self.space();
                    if self.chars.get(self.at) == Some(&']') {
                        self.at += 1;
                        return Some(Yaml::Seq(items));
                    }
                    let item = self.node()?;
                    self.space();
                    if self.chars.get(self.at) == Some(&':') {
                        self.at += 1;
                        let value = self.node()?;
                        items.push(Yaml::Map(vec![(item, value)]));
                    } else {
                        items.push(item);
                    }
                    self.space();
                    match self.chars.get(self.at)? {
                        ',' => self.at += 1,
                        ']' => {}
                        _ => return None,
                    }
                }
            }
            '{' => {
                self.at += 1;
                let mut pairs = Vec::new();
                loop {
                    self.space();
                    if self.chars.get(self.at) == Some(&'}') {
                        self.at += 1;
                        return Some(Yaml::Map(pairs));
                    }
                    let key = self.node()?;
                    self.space();
                    let value = if self.chars.get(self.at) == Some(&':') {
                        self.at += 1;
                        self.space();
                        if matches!(self.chars.get(self.at), Some(',' | '}')) {
                            Yaml::Null
                        } else {
                            self.node()?
                        }
                    } else {
                        Yaml::Null
                    };
                    pairs.push((key, value));
                    self.space();
                    match self.chars.get(self.at)? {
                        ',' => self.at += 1,
                        '}' => {}
                        _ => return None,
                    }
                }
            }
            '"' | '\'' => {
                let rest: String = self.chars[self.at..].iter().collect();
                let (value, after) = quoted(&rest)?;
                self.at = self.chars.len() - after.chars().count();
                Some(Yaml::Str(value))
            }
            '*' | '@' | '`' | '%' | '!' | '&' => None,
            _ => {
                let start = self.at;
                while let Some(c) = self.chars.get(self.at) {
                    let colon_ends = *c == ':'
                        && matches!(
                            self.chars.get(self.at + 1),
                            None | Some(' ' | ',' | ']' | '}')
                        );
                    if matches!(c, ',' | ']' | '}') || colon_ends {
                        break;
                    }
                    self.at += 1;
                }
                let text: String = self.chars[start..self.at].iter().collect();
                plain(text.trim())
            }
        }
    }
}

/// A plain scalar typed as Psych's `ScalarScanner#tokenize` types it.
fn plain(s: &str) -> Option<Yaml> {
    use std::sync::LazyLock;

    use regex::Regex;
    static STRINGY: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[^\d.:-]?[[:alpha:]_\s!@#$%^&*(){}<>|/\\~;=]+").unwrap());
    static TIME: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^-?\d{4}-\d{1,2}-\d{1,2}(?:[Tt]|\s+)\d{1,2}:\d\d:\d\d(?:\.\d*)?(?:\s*(?:Z|[-+]\d{1,2}:?(?:\d\d)?))?$").unwrap()
    });
    static DATE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\d{4}-(?:1[012]|0\d|\d)-(?:[12]\d|3[01]|0\d|\d)$").unwrap());
    static SEXAGESIMAL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[-+]?[0-9][0-9_]*(:[0-5]?[0-9]){1,2}$").unwrap());
    static SEXAGESIMAL_FLOAT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[-+]?[0-9][0-9_]*(:[0-5]?[0-9]){1,2}\.[0-9_]*$").unwrap());
    static FLOAT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:[-+]?([0-9][0-9_,]*)?\.[0-9]*([eE][-+][0-9]+)?|[-+]?\.(inf|Inf|INF)|\.(nan|NaN|NAN))$").unwrap()
    });
    static INTEGER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:[-+]?0b[0-1_,]+|[-+]?0[0-7_,]+|[-+]?(?:0|[1-9](?:[0-9]|,[0-9]|_[0-9])*)|[-+]?0x[0-9a-fA-F_,]+)$").unwrap()
    });

    if s.is_empty() {
        return Some(Yaml::Null);
    }
    if STRINGY.is_match(s) {
        if s.chars().count() > 5 {
            return Some(Yaml::Str(s.into()));
        }
        let lower = s.to_lowercase();
        if !lower.starts_with(['y', 't', 'o', 'n', 'f', '~']) {
            return Some(Yaml::Str(s.into()));
        }
        return Some(match lower.as_str() {
            "~" | "null" => Yaml::Null,
            "yes" | "true" | "on" => Yaml::Bool(true),
            "no" | "false" | "off" => Yaml::Bool(false),
            _ => Yaml::Str(s.into()),
        });
    }
    if s == "~" {
        return Some(Yaml::Null);
    }
    if TIME.is_match(s) {
        return Some(time(s).map_or_else(|| Yaml::Str(s.into()), Yaml::Time));
    }
    if DATE.is_match(s) {
        let mut parts = s.split('-').map(|p| p.parse::<u32>().ok());
        let (y, m, d) = (parts.next()??, parts.next()??, parts.next()??);
        return Some(match NaiveDate::from_ymd_opt(y as i32, m, d) {
            Some(date) => Yaml::Date(date.format("%Y-%m-%d").to_string()),
            None => Yaml::Str(s.into()),
        });
    }
    let lower = s.to_lowercase();
    if lower == ".inf" || lower == "+.inf" {
        return Some(Yaml::Float(f64::INFINITY));
    }
    if lower == "-.inf" {
        return Some(Yaml::Float(f64::NEG_INFINITY));
    }
    if lower == ".nan" {
        return Some(Yaml::Float(f64::NAN));
    }
    if s.len() > 1 && s.starts_with(':') {
        // A Symbol, which safe_load refuses.
        return None;
    }
    if SEXAGESIMAL.is_match(s) {
        let negative = s.starts_with('-');
        let parts: Vec<&str> = s.trim_start_matches(['-', '+']).split(':').collect();
        let mut total: i128 = 0;
        // Psych weights part i by 60 ** |i - 2|: "1:30" is 5400.
        for (e, part) in parts.iter().enumerate() {
            let v: i128 = part.replace('_', "").parse().ok()?;
            total += v * 60i128.pow((e as i32 - 2).unsigned_abs());
        }
        return Some(Yaml::Int(format!(
            "{}{total}",
            if negative { "-" } else { "" }
        )));
    }
    if SEXAGESIMAL_FLOAT.is_match(s) {
        return Some(Yaml::Str(s.into()));
    }
    if FLOAT.is_match(s) {
        if s == "." || s == "-." || s == "+." {
            return Some(Yaml::Str(s.into()));
        }
        let cleaned: String = s.chars().filter(|c| *c != ',' && *c != '_').collect();
        let cleaned = cleaned.replace(".e", "e").replace(".E", "E");
        let cleaned = cleaned.strip_suffix('.').unwrap_or(&cleaned).to_string();
        return Some(match cleaned.parse::<f64>() {
            Ok(f) => Yaml::Float(f),
            Err(_) => Yaml::Str(s.into()),
        });
    }
    if INTEGER.is_match(s) {
        let cleaned: String = s.chars().filter(|c| *c != ',' && *c != '_').collect();
        let (negative, digits) = match cleaned.strip_prefix('-') {
            Some(rest) => (true, rest.to_string()),
            None => (false, cleaned.trim_start_matches('+').to_string()),
        };
        let (radix, digits) = if let Some(d) = digits.strip_prefix("0b") {
            (2, d)
        } else if let Some(d) = digits.strip_prefix("0x") {
            (16, d)
        } else if digits.len() > 1 && digits.starts_with('0') {
            (8, &digits[1..])
        } else {
            (10, digits.as_str())
        };
        let Ok(value) = i128::from_str_radix(digits, radix) else {
            return Some(Yaml::Str(s.into()));
        };
        return Some(Yaml::Int(format!(
            "{}{value}",
            if negative && value != 0 { "-" } else { "" }
        )));
    }
    Some(Yaml::Str(s.into()))
}

/// Psych's `parse_time`, written as Ruby's `Time#to_s`. A time without a
/// zone is read in the process's local zone, as Ruby's `Time.at` does.
fn time(s: &str) -> Option<String> {
    let (date, rest) = s.split_once(['T', 't', ' '])?;
    let mut parts = date.split('-').filter(|p| !p.is_empty());
    let y: i32 = parts.next()?.parse().ok()?;
    let y = if s.starts_with('-') { -y } else { y };
    let m: u32 = parts.next()?.parse().ok()?;
    let d: u32 = parts.next()?.parse().ok()?;
    let rest = rest.trim_start();
    let clock_end = rest
        .find(|c: char| !(c.is_ascii_digit() || c == ':' || c == '.'))
        .unwrap_or(rest.len());
    let (clock, zone) = (&rest[..clock_end], rest[clock_end..].trim());
    let (hms, frac) = clock.split_once('.').unwrap_or((clock, ""));
    let mut hms = hms.split(':').map(|p| p.parse::<u32>().ok());
    let (h, mi, sec) = (hms.next()??, hms.next()??, hms.next()??);
    let micros: u32 = format!("{frac:0<6}")[..6].parse().unwrap_or(0);
    let naive = NaiveDate::from_ymd_opt(y, m, d)?.and_hms_micro_opt(h, mi, sec, micros)?;
    let stamp = |at: NaiveDateTime| at.format("%Y-%m-%d %H:%M:%S").to_string();
    if zone == "Z" {
        return Some(format!("{} UTC", stamp(naive)));
    }
    if zone.is_empty() {
        let local = Local.from_utc_datetime(&naive);
        return Some(local.format("%Y-%m-%d %H:%M:%S %z").to_string());
    }
    let (sign, digits) = zone.split_at(1);
    let (hours, minutes) = match digits.split_once(':') {
        Some((h, m)) => (h.parse::<i32>().ok()?, m.parse::<i32>().ok()?),
        None if digits.len() > 2 => (
            digits[..digits.len() - 2].parse().ok()?,
            digits[digits.len() - 2..].parse().ok()?,
        ),
        None => (digits.parse().ok()?, 0),
    };
    let seconds = (hours * 3600 + minutes * 60) * if sign == "-" { -1 } else { 1 };
    let offset = FixedOffset::east_opt(seconds)?;
    let at = offset.from_local_datetime(&naive).single()?;
    Some(at.format("%Y-%m-%d %H:%M:%S %z").to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn props(text: &str) -> Vec<(String, String)> {
        let Some(Yaml::Map(pairs)) = load(text) else {
            return vec![];
        };
        pairs
            .into_iter()
            .map(|(k, v)| (k.to_ruby_s(), v.to_ruby_s()))
            .collect()
    }

    fn pair(k: &str, v: &str) -> (String, String) {
        (k.into(), v.into())
    }

    // Expected values are what Ruby 3.4's YAML.safe_load(..., permitted_classes:
    // [Date, Time]) gives, then to_s on each value.
    #[test]
    fn scalars_are_typed_as_psych_types_them() {
        assert_eq!(
            props(
                "a: 1,000\nb: 2026-1-5\nc: 1.5\nd: [x, 2]\ne: 017\nf: 1e5\nh: yes\ni: ~\nj: 1e16\nk: 0.00001"
            ),
            vec![
                pair("a", "1000"),
                pair("b", "2026-01-05"),
                pair("c", "1.5"),
                pair("d", "[\"x\", 2]"),
                pair("e", "15"),
                pair("f", "1e5"),
                pair("h", "true"),
                pair("i", ""),
                pair("j", "1e16"),
                pair("k", "1.0e-05"),
            ]
        );
        assert_eq!(
            props(
                "a: 1:30\nb: 2026-11-20T10:00:00Z\nc: 2026-11-20 10:00:00 +02:00\nd: 0x1F\ne: .5\nf: 1."
            ),
            vec![
                pair("a", "5400"),
                pair("b", "2026-11-20 10:00:00 UTC"),
                pair("c", "2026-11-20 10:00:00 +0200"),
                pair("d", "31"),
                pair("e", "0.5"),
                pair("f", "1.0"),
            ]
        );
        assert_eq!(
            props("a: |\n  one\n  two\n\nb: >\n  one\n  two\n\n  three\n"),
            vec![pair("a", "one\ntwo\n"), pair("b", "one two\nthree\n")]
        );
    }

    #[test]
    fn sequences_may_sit_at_their_keys_indent() {
        assert_eq!(
            load("tags:\n- a\n- 'b c'\naliases: [Log, \"x, y\"]"),
            Some(Yaml::Map(vec![
                (
                    Yaml::Str("tags".into()),
                    Yaml::Seq(vec![Yaml::Str("a".into()), Yaml::Str("b c".into())])
                ),
                (
                    Yaml::Str("aliases".into()),
                    Yaml::Seq(vec![Yaml::Str("Log".into()), Yaml::Str("x, y".into())])
                ),
            ]))
        );
    }

    #[test]
    fn what_psych_refuses_is_none() {
        assert_eq!(load("a: :sym"), None);
        assert_eq!(load("a: *ref"), None);
        assert_eq!(load("a: b: c"), None);
        assert_eq!(load("a: [x"), None);
    }

    #[test]
    fn deep_nesting_is_refused_without_overflowing_the_stack() {
        let depth = 200_000;
        let flow = format!("a: {}{}", "[".repeat(depth), "]".repeat(depth));
        assert_eq!(load(&flow), None);
        let block = format!("a:\n  {}x", "- ".repeat(depth));
        assert_eq!(load(&block), None);
        let shallow = format!("a: {}1{}", "[".repeat(20), "]".repeat(20));
        assert!(load(&shallow).is_some());
    }
}
