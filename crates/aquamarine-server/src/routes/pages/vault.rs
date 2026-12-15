//! Pages as an Obsidian vault: `VaultExport` writes every active note as a
//! Markdown file in a zip, and `VaultImport` makes or updates notes from
//! Markdown files, with folders as parent pages.
use std::collections::HashMap;
use std::io::{Cursor, Write};
use std::sync::LazyLock;

use chrono::{NaiveDate, NaiveDateTime};
use chrono_tz::Tz;
use regex::Regex;
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;
use zip::CompressionMethod;
use zip::write::SimpleFileOptions;

use super::{COLUMNS, PageRow, Save, canvas, locked, refresh_links, text};
use crate::changes::Changes;
use crate::params::{blank, strip};
use crate::{ApiError, tags, time};

/// `VaultExport#to_zip`: active notes by id, each at its folder path, a
/// repeated path numbered " (2)" and on.
pub async fn export_zip(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
) -> Result<Vec<u8>, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS}, created_at FROM pages \
         WHERE account_id = $1 AND archived_at IS NULL AND kind IN ('page', 'canvas') ORDER BY id"
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let mut notes = Vec::with_capacity(rows.len());
    for row in &rows {
        let created_at: NaiveDateTime = row.try_get("created_at")?;
        notes.push((PageRow::from_row(row)?, created_at));
    }
    if notes.iter().any(|(page, _)| !page.readable()) {
        return Err(locked(
            "pages are end-to-end encrypted; the desktop app's workspace folder holds them as Markdown",
        ));
    }
    let ids: Vec<Uuid> = notes.iter().map(|(page, _)| page.id).collect();
    let tag_names = tags::names(conn, "Page", &ids).await?;
    let tree = tree(conn, account).await?;

    // Every path is numbered before any file is written, so a canvas's note
    // cards can name the file each note was written to.
    let mut used: HashMap<String, usize> = HashMap::new();
    let mut paths: HashMap<Uuid, String> = HashMap::new();
    for (page, _) in &notes {
        let extension = if page.kind == canvas::KIND {
            ".canvas"
        } else {
            ".md"
        };
        let stem = path_for(page.parent_id, page.display_title(), &tree);
        let mut path = format!("{stem}{extension}");
        let count = used.entry(path.to_lowercase()).or_insert(0);
        *count += 1;
        if *count > 1 {
            path = format!("{stem} ({count}){extension}");
        }
        paths.insert(page.id, path);
    }

    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (page, created_at) in &notes {
        let is_canvas = page.kind == canvas::KIND;
        let path = paths[&page.id].clone();
        // A canvas is its JSON Canvas file, with note cards pointed at the
        // files their notes were written to; an empty one has no nodes.
        let text = if is_canvas {
            if page.body.is_empty() {
                "{}".to_string()
            } else {
                canvas::with_paths(&page.body, &paths).unwrap_or_else(|| page.body.clone())
            }
        } else {
            let tags = tag_names.get(&page.id).cloned().unwrap_or_default();
            let created = time::date_in(*created_at, zone);
            let updated = time::date_in(page.updated_at, zone);
            markdown_for(page, &tags, created, updated)
        };
        zip.start_file(path, options)
            .map_err(|_| ApiError::internal())?;
        zip.write_all(text.as_bytes())
            .map_err(|_| ApiError::internal())?;
    }
    Ok(zip.finish().map_err(|_| ApiError::internal())?.into_inner())
}

type Tree = HashMap<Uuid, (Option<Uuid>, String, String)>;

/// Each page of the account by id, with its parent, kind and title.
async fn tree(conn: &mut PgConnection, account: Uuid) -> Result<Tree, ApiError> {
    let rows = sqlx::query("SELECT id, parent_id, kind, title FROM pages WHERE account_id = $1")
        .bind(account)
        .fetch_all(&mut *conn)
        .await?;
    tree_of(&rows)
}

/// The pages among `ids` and all their ancestors, as [`tree`] holds them.
async fn ancestors(conn: &mut PgConnection, account: Uuid, ids: &[Uuid]) -> Result<Tree, ApiError> {
    if ids.is_empty() {
        return Ok(Tree::new());
    }
    let rows = sqlx::query(
        "WITH RECURSIVE up AS ( \
           SELECT id, parent_id, kind, title FROM pages WHERE account_id = $1 AND id = ANY($2) \
           UNION \
           SELECT p.id, p.parent_id, p.kind, p.title FROM pages p JOIN up ON p.id = up.parent_id \
           WHERE p.account_id = $1) \
         SELECT id, parent_id, kind, title FROM up",
    )
    .bind(account)
    .bind(ids)
    .fetch_all(&mut *conn)
    .await?;
    tree_of(&rows)
}

fn tree_of(rows: &[PgRow]) -> Result<Tree, ApiError> {
    let mut tree = Tree::new();
    for row in rows {
        tree.insert(
            row.try_get("id")?,
            (
                row.try_get("parent_id")?,
                row.try_get("kind")?,
                row.try_get("title")?,
            ),
        );
    }
    Ok(tree)
}

/// The active note at `path` ("Work/Budget.md", any case) when exactly one
/// is there before numbering.
pub(super) async fn only_note_at(
    conn: &mut PgConnection,
    account: Uuid,
    paths: &[String],
) -> Result<HashMap<String, Uuid>, ApiError> {
    let wanted: Vec<String> = paths.iter().map(|path| path.to_lowercase()).collect();
    let names: Vec<&str> = wanted
        .iter()
        .map(|path| {
            let name = &path[path.rfind('/').map_or(0, |i| i + 1)..];
            name.strip_suffix(".md").unwrap_or(name)
        })
        .collect();
    // Only notes whose file name could be one of `names`, as `file_name`
    // writes it; their full paths are checked below.
    let rows = sqlx::query(
        "SELECT id, parent_id, title FROM pages \
         WHERE account_id = $1 AND archived_at IS NULL AND kind = 'page' \
         AND (lower(btrim(translate(title, E'\\\\/:*?\"<>|', '---------'), E' \\t\\n\\x0b\\x0c\\r')) = ANY($2) \
              OR ('untitled' = ANY($2) AND title ~ '^[[:space:].]*$'))",
    )
    .bind(account)
    .bind(&names)
    .fetch_all(&mut *conn)
    .await?;
    let parents: Vec<Uuid> = rows
        .iter()
        .filter_map(|row| row.try_get::<Option<Uuid>, _>("parent_id").ok().flatten())
        .collect();
    let tree = ancestors(conn, account, &parents).await?;
    let mut found: HashMap<String, Vec<Uuid>> = HashMap::new();
    for row in rows {
        let title: String = row.try_get("title")?;
        let path = format!(
            "{}.md",
            path_for(row.try_get("parent_id")?, display_title(&title), &tree)
        )
        .to_lowercase();
        if wanted.contains(&path) {
            found.entry(path).or_default().push(row.try_get("id")?);
        }
    }
    Ok(found
        .into_iter()
        .filter_map(|(path, ids)| (ids.len() == 1).then(|| (path, ids[0])))
        .collect())
}

/// `VaultExport#path_for`, without the extension: the non-section
/// ancestors, root first, as folders. `Page#ancestors` stops 50 pages up.
fn path_for(parent_id: Option<Uuid>, title: &str, tree: &Tree) -> String {
    let mut chain = Vec::new();
    let mut node = parent_id.and_then(|id| tree.get(&id));
    while let Some((parent, kind, title)) = node {
        if chain.len() == 50 {
            break;
        }
        chain.push((kind.as_str(), title.as_str()));
        node = parent.and_then(|id| tree.get(&id));
    }
    let mut parts: Vec<String> = chain
        .iter()
        .rev()
        .filter(|(kind, _)| *kind != "section")
        .map(|(_, title)| file_name(display_title(title)))
        .collect();
    parts.push(file_name(title));
    parts.join("/")
}

fn display_title(title: &str) -> &str {
    if blank(title) { "Untitled" } else { title }
}

/// `VaultExport#file_name`.
pub(crate) fn file_name(title: &str) -> String {
    let replaced: String = title
        .chars()
        .map(|c| {
            if matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '-'
            } else {
                c
            }
        })
        .collect();
    let name = strip(&replaced);
    // A title of only dots would be "." or ".." in the archive's paths.
    if name.chars().all(|c| c == '.') {
        "Untitled".into()
    } else {
        name.into()
    }
}

/// `VaultExport#markdown_for`: a body with frontmatter as it is, else one
/// with the page's tags, aliases, icon and dates as frontmatter.
fn markdown_for(page: &PageRow, tags: &[String], created: NaiveDate, updated: NaiveDate) -> String {
    if text::has_frontmatter(&page.body) {
        return page.body.clone();
    }
    let mut yaml = String::from("---\n");
    for (key, list) in [("tags", tags), ("aliases", page.aliases.as_slice())] {
        if !list.is_empty() {
            yaml.push_str(key);
            yaml.push_str(":\n");
            for item in list {
                yaml.push_str("- ");
                yaml.push_str(&yaml_scalar(item, 2));
                yaml.push('\n');
            }
        }
    }
    if let Some(icon) = page.icon.as_deref().filter(|i| !blank(i)) {
        yaml.push_str("icon: ");
        yaml.push_str(&yaml_scalar(icon, 6));
        yaml.push('\n');
    }
    for (key, date) in [("created", created), ("updated", updated)] {
        yaml.push_str(&format!("{key}: '{date}'\n"));
    }
    format!("{yaml}---\n{}", page.body)
}

// ---------------------------------------------------------------------------
// A string as Psych's `to_yaml` writes it as a block mapping value or
// sequence item: Psych picks a style, then libyaml quotes a plain scalar it
// cannot write plain, folding long lines at a space past column 80.

/// Psych's `/^[^[:word:]][^"]*$/`, whose anchors match at every line.
static NON_WORD_LINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?m)^\W[^"]*$"#).unwrap());

/// `Psych::ScalarScanner`'s check for text that reads as a string.
static STRINGISH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[^0-9.:\-]?[\p{Alphabetic}_ \t\n\x0B\x0C\r!@#$%^&*(){}<>|/\\~;=]+").unwrap()
});
static TIME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^-?[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:[Tt]|\s+)[0-9]{1,2}:[0-9][0-9]:[0-9][0-9](?:\.[0-9]*)?(?:\s*(?:Z|[-+][0-9]{1,2}:?(?:[0-9][0-9])?))?$",
    )
    .unwrap()
});
static DATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^([0-9]{4})-(1[012]|0[0-9]|[0-9])-([12][0-9]|3[01]|0[0-9]|[0-9])$").unwrap()
});
static SEXAGESIMAL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[-+]?[0-9][0-9_]*(:[0-5]?[0-9]){1,2}(\.[0-9_]*)?$").unwrap());
static FLOAT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:[-+]?([0-9][0-9_,]*)?\.[0-9]*([eE][-+][0-9]+)?)$").unwrap());
static INTEGER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(?:[-+]?0b[0-1_,]+|[-+]?0[0-7_,]+|[-+]?(?:0|[1-9](?:[0-9]|,[0-9]|_[0-9])*)|[-+]?0x[0-9a-fA-F_,]+)$",
    )
    .unwrap()
});
static OCTAL_LIKE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^0[0-7]*[89]").unwrap());

/// Whether `ScalarScanner#tokenize` leaves the text a string.
fn reads_as_string(s: &str) -> bool {
    if s.is_empty() {
        return false;
    }
    if STRINGISH.is_match(s) || s.contains('\n') {
        if s.chars().count() > 5 {
            return true;
        }
        let lower = s.to_ascii_lowercase();
        if !lower.starts_with(['y', 't', 'o', 'n', 'f', '~']) {
            return true;
        }
        return !matches!(
            lower.as_str(),
            "~" | "null" | "yes" | "true" | "on" | "no" | "false" | "off"
        );
    }
    if TIME.is_match(s) {
        return false;
    }
    if let Some(caps) = DATE.captures(s) {
        let part = |i: usize| caps[i].parse::<u32>().unwrap_or(0);
        let year = caps[1].parse::<i32>().unwrap_or(0);
        return NaiveDate::from_ymd_opt(year, part(2), part(3)).is_none();
    }
    let lower = s.to_ascii_lowercase();
    if matches!(lower.as_str(), ".inf" | "+.inf" | "-.inf" | ".nan") {
        return false;
    }
    if s.starts_with(':') && s.len() > 1 {
        return false;
    }
    if SEXAGESIMAL.is_match(s) {
        return false;
    }
    if FLOAT.is_match(s) {
        return matches!(s, "." | "+." | "-.");
    }
    !INTEGER.is_match(s)
}

/// libyaml's printable set (unicode output on).
fn printable(c: char) -> bool {
    matches!(c, '\n' | '\x20'..='\x7e' | '\u{a0}'..='\u{d7ff}' | '\u{e000}'..='\u{fffd}')
        && c != '\u{feff}'
}

fn is_break(c: char) -> bool {
    matches!(c, '\r' | '\n' | '\u{85}' | '\u{2028}' | '\u{2029}')
}

fn is_blank(c: Option<char>) -> bool {
    c.is_none_or(|c| c == ' ' || c == '\t' || is_break(c) || c == '\0')
}

struct Analysis {
    block_plain: bool,
    single_quoted: bool,
    block: bool,
}

/// `yaml_emitter_analyze_scalar`, for a block context.
fn analyze(s: &str) -> Analysis {
    let chars: Vec<char> = s.chars().collect();
    let mut block_indicators = s.starts_with("---") || s.starts_with("...");
    let (mut leading_space, mut leading_break) = (false, false);
    let (mut trailing_space, mut trailing_break) = (false, false);
    let (mut break_space, mut space_break) = (false, false);
    let (mut previous_space, mut previous_break) = (false, false);
    let (mut special, mut line_breaks) = (false, false);
    let mut preceded_by_whitespace = true;
    for (i, &c) in chars.iter().enumerate() {
        let followed_by_whitespace = is_blank(chars.get(i + 1).copied());
        let last = i + 1 == chars.len();
        // Only block indicators matter outside flow collections.
        if i == 0 {
            block_indicators |= "#,[]{}&*!|>'\"%@`".contains(c)
                || (matches!(c, '?' | ':' | '-') && followed_by_whitespace);
        } else {
            block_indicators |=
                (c == ':' && followed_by_whitespace) || (c == '#' && preceded_by_whitespace);
        }
        if !printable(c) {
            special = true;
        }
        if is_break(c) {
            line_breaks = true;
        }
        if c == ' ' {
            leading_space |= i == 0;
            trailing_space |= last;
            break_space |= previous_break;
            previous_space = true;
            previous_break = false;
        } else if is_break(c) {
            leading_break |= i == 0;
            trailing_break |= last;
            space_break |= previous_space;
            previous_break = true;
            previous_space = false;
        } else {
            previous_space = false;
            previous_break = false;
        }
        preceded_by_whitespace = is_blank(Some(c));
    }
    let mut out = Analysis {
        block_plain: true,
        single_quoted: true,
        block: true,
    };
    if leading_space || leading_break || trailing_space || trailing_break {
        out.block_plain = false;
    }
    if trailing_space {
        out.block = false;
    }
    if break_space {
        out.block_plain = false;
        out.single_quoted = false;
    }
    if space_break || special {
        out.block_plain = false;
        out.single_quoted = false;
        out.block = false;
    }
    if line_breaks || block_indicators {
        out.block_plain = false;
    }
    out
}

enum Style {
    Plain,
    Single,
    Double,
    Literal,
}

/// `Psych::Visitors::YAMLTree#visit_String`, then libyaml's
/// `yaml_emitter_select_scalar_style`.
/// `column` is where the scalar starts on its line.
fn yaml_scalar(s: &str, column: usize) -> String {
    let multiline = s
        .char_indices()
        .any(|(i, c)| c == '\n' && !matches!(&s[i + 1..], "" | "\n"));
    let mut style = if multiline {
        Style::Literal
    } else if s == "<<" {
        return "!!str '<<'".into();
    } else if matches!(s, "y" | "Y" | "n" | "N") || NON_WORD_LINE.is_match(s) {
        Style::Double
    } else if !reads_as_string(s) || OCTAL_LIKE.is_match(s) {
        Style::Single
    } else {
        Style::Plain
    };
    let analysis = analyze(s);
    if matches!(style, Style::Plain) && (!analysis.block_plain || s.is_empty()) {
        style = Style::Single;
    }
    if matches!(style, Style::Single) && !analysis.single_quoted {
        style = Style::Double;
    }
    if matches!(style, Style::Literal) && !analysis.block {
        style = Style::Double;
    }
    match style {
        Style::Plain => plain(s, column),
        Style::Single => single_quoted(s, column),
        Style::Double => double_quoted(s, column),
        Style::Literal => {
            let chomp = if s.ends_with("\n\n") {
                "+"
            } else if s.ends_with('\n') {
                ""
            } else {
                "-"
            };
            let mut out = format!("|{chomp}");
            for line in s.strip_suffix('\n').unwrap_or(s).split('\n') {
                out.push('\n');
                if !line.is_empty() {
                    out.push_str("  ");
                    out.push_str(line);
                }
            }
            out
        }
    }
}

/// libyaml's line width (`best_width`).
const WIDTH: usize = 80;
/// Where a folded line resumes: both the mapping values and the sequence
/// items here are indented two spaces.
const INDENT: usize = 2;

/// libyaml's output with its column count.
struct Out {
    text: String,
    column: usize,
}

impl Out {
    fn new(column: usize) -> Self {
        Self {
            text: String::new(),
            column,
        }
    }

    fn put(&mut self, s: &str) {
        self.text.push_str(s);
        self.column += s.chars().count();
    }

    fn newline(&mut self) {
        self.text.push('\n');
        self.column = 0;
    }

    /// `yaml_emitter_write_indent` once a line has been started.
    fn indent(&mut self) {
        if self.column >= INDENT {
            self.newline();
        }
        while self.column < INDENT {
            self.put(" ");
        }
    }
}

/// Whether a space at `i` is where libyaml folds the line.
fn folds(out: &Out, chars: &[char], i: usize, spaces: bool) -> bool {
    !spaces && out.column > WIDTH && chars.get(i + 1).is_some_and(|c| *c != ' ')
}

/// `yaml_emitter_write_plain_scalar`.
fn plain(s: &str, column: usize) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = Out::new(column);
    let mut spaces = false;
    for (i, &c) in chars.iter().enumerate() {
        if c == ' ' {
            if folds(&out, &chars, i, spaces) {
                out.indent();
            } else {
                out.put(" ");
            }
            spaces = true;
        } else {
            out.put(c.encode_utf8(&mut [0; 4]));
            spaces = false;
        }
    }
    out.text
}

/// `yaml_emitter_write_single_quoted`.
fn single_quoted(s: &str, column: usize) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = Out::new(column);
    out.put("'");
    let (mut spaces, mut breaks) = (false, false);
    for (i, &c) in chars.iter().enumerate() {
        if c == ' ' {
            if i != 0 && i + 1 != chars.len() && folds(&out, &chars, i, spaces) {
                out.indent();
            } else {
                out.put(" ");
            }
            spaces = true;
        } else if is_break(c) {
            if !breaks && c == '\n' {
                out.newline();
            }
            out.newline();
            breaks = true;
        } else {
            if breaks {
                out.indent();
            }
            if c == '\'' {
                out.put("'");
            }
            out.put(c.encode_utf8(&mut [0; 4]));
            spaces = false;
            breaks = false;
        }
    }
    if breaks {
        out.indent();
    }
    out.put("'");
    out.text
}

/// `yaml_emitter_write_double_quoted`.
fn double_quoted(s: &str, column: usize) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = Out::new(column);
    out.put("\"");
    let mut spaces = false;
    for (i, &c) in chars.iter().enumerate() {
        let escape = !printable(c) || c == '\u{feff}' || is_break(c) || c == '"' || c == '\\';
        if c == ' ' {
            if i != 0 && i + 1 != chars.len() && !spaces && out.column > WIDTH {
                out.indent();
                if chars.get(i + 1) == Some(&' ') {
                    out.put("\\");
                }
            } else {
                out.put(" ");
            }
            spaces = true;
            continue;
        }
        spaces = false;
        if !escape {
            out.put(c.encode_utf8(&mut [0; 4]));
            continue;
        }
        let escaped = match c {
            '\0' => "\\0".to_string(),
            '\x07' => "\\a".into(),
            '\x08' => "\\b".into(),
            '\t' => "\\t".into(),
            '\n' => "\\n".into(),
            '\x0b' => "\\v".into(),
            '\x0c' => "\\f".into(),
            '\r' => "\\r".into(),
            '\x1b' => "\\e".into(),
            '"' => "\\\"".into(),
            '\\' => "\\\\".into(),
            '\u{85}' => "\\N".into(),
            '\u{a0}' => "\\_".into(),
            '\u{2028}' => "\\L".into(),
            '\u{2029}' => "\\P".into(),
            c if (c as u32) <= 0xff => format!("\\x{:02X}", c as u32),
            c if (c as u32) <= 0xffff => format!("\\u{:04X}", c as u32),
            c => format!("\\U{:08X}", c as u32),
        };
        out.put(&escaped);
    }
    out.put("\"");
    out.text
}

// ---------------------------------------------------------------------------
// Import

/// `VaultImport::Result`.
#[derive(Default)]
pub struct Counts {
    pub created: u64,
    /// Always 0 from a vault: an import never changes an existing note.
    /// Kept because the import answer and its clients carry it.
    pub updated: u64,
    pub skipped: u64,
}

/// `VaultImport#import_notes`: `notes` are (path, contents) pairs such as
/// ("Folder/Sub/Note.md", ...). Hidden paths, other files and text that is
/// not UTF-8 are passed over without counting.
pub async fn import_notes(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    mut notes: Vec<(String, Vec<u8>)>,
    counts: &mut Counts,
) -> Result<(), ApiError> {
    notes.sort_by(|a, b| a.0.cmp(&b.0));
    let mut imported: Vec<PageRow> = Vec::new();
    for (path, body) in notes {
        if path.starts_with('.') || path.contains("/.") || !path.ends_with(".md") {
            continue;
        }
        let Ok(body) = String::from_utf8(body) else {
            continue;
        };
        let mut segments: Vec<&str> = path
            .strip_prefix('/')
            .unwrap_or(&path)
            .split('/')
            .filter(|s| !blank(s))
            .collect();
        let Some(last) = segments.pop() else { continue };
        let title = strip(last.strip_suffix(".md").unwrap_or(last));
        if blank(title) {
            continue;
        }
        let mut parent = None;
        for name in segments {
            parent = Some(folder(conn, account, changes, name, parent).await?);
        }
        // A note of that name with other text is kept as it is; the import
        // becomes a copy beside it, or matches a copy an earlier import made.
        let mut title: String = title.chars().take(TITLE_LIMIT).collect();
        let mut base = None;
        let mut copy = 1;
        let page = loop {
            let Some(page) = same_title(conn, account, parent, &title).await? else {
                let mut page = PageRow::new();
                page.title = title;
                page.body = body;
                page.parent_id = parent;
                counts.created += 1;
                break Save::create(page).run(conn, account, changes, None).await?;
            };
            if page.body == body {
                break page;
            }
            let base = base.get_or_insert_with(|| page.title.clone());
            title = copy_title(base, copy);
            copy += 1;
        };
        imported.push(page);
    }
    // Again once every note exists, so a link to a later note resolves.
    let stamp = time::now();
    for page in &imported {
        refresh_links(conn, account, page, stamp).await?;
    }
    Ok(())
}

/// The longest page title.
const TITLE_LIMIT: usize = 200;

/// An active page titled `title` under `parent`, ignoring case.
async fn same_title(
    conn: &mut PgConnection,
    account: Uuid,
    parent: Option<Uuid>,
    title: &str,
) -> Result<Option<PageRow>, ApiError> {
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM pages WHERE account_id = $1 AND archived_at IS NULL \
         AND kind = 'page' AND parent_id IS NOT DISTINCT FROM $2 AND LOWER(title) = $3 LIMIT 1"
    ))
    .bind(account)
    .bind(parent)
    .bind(title.to_lowercase())
    .fetch_optional(&mut *conn)
    .await?;
    Ok(row.map(|row| PageRow::from_row(&row)).transpose()?)
}

/// The title of the `n`th imported copy of `base`: "Plan (imported)", then
/// "Plan (imported 2)", within the title limit.
fn copy_title(base: &str, n: u32) -> String {
    let suffix = if n == 1 {
        " (imported)".to_string()
    } else {
        format!(" (imported {n})")
    };
    let keep = TITLE_LIMIT.saturating_sub(suffix.chars().count());
    format!("{}{suffix}", base.chars().take(keep).collect::<String>())
}

/// `VaultImport#folder`: an active page or folder of that name under
/// `parent`, else a new folder.
async fn folder(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    name: &str,
    parent: Option<Uuid>,
) -> Result<Uuid, ApiError> {
    let name = strip(name);
    let found: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM pages WHERE account_id = $1 AND archived_at IS NULL \
         AND kind IN ('page', 'folder') AND parent_id IS NOT DISTINCT FROM $2 \
         AND LOWER(title) = $3 LIMIT 1",
    )
    .bind(account)
    .bind(parent)
    .bind(name.to_lowercase())
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(id) = found {
        return Ok(id);
    }
    let mut page = PageRow::new();
    page.title = name.chars().take(TITLE_LIMIT).collect();
    page.parent_id = parent;
    page.kind = "folder".into();
    Ok(Save::create(page)
        .run(conn, account, changes, None)
        .await?
        .id)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each pair was written by Psych 5 (`{"k" => s}.to_yaml`).
    #[test]
    fn scalars_quote_like_psych() {
        for (input, expected) in [
            ("a", "a"),
            ("123", "'123'"),
            ("1.5", "'1.5'"),
            ("yes", "'yes'"),
            ("Yes", "'Yes'"),
            ("on", "'on'"),
            ("null", "'null'"),
            ("~", "\"~\""),
            ("y", "\"y\""),
            ("2026-11-13", "'2026-11-13'"),
            (":sym", "\":sym\""),
            ("a: b", "'a: b'"),
            ("a #b", "'a #b'"),
            ("#tag", "\"#tag\""),
            ("- x", "\"- x\""),
            (" lead", "\" lead\""),
            ("trail ", "'trail '"),
            ("📝", "\"\\U0001F4DD\""),
            ("café", "café"),
            ("x\"y", "x\"y"),
            ("\"q", "\"\\\"q\""),
            ("it's", "it's"),
            ("a,b", "a,b"),
            ("multi\nline", "|-\n  multi\n  line"),
            ("0o12", "0o12"),
            ("012", "'012'"),
            ("089", "'089'"),
            ("1_000", "'1_000'"),
            ("0x1F", "'0x1F'"),
            ("1e3", "1e3"),
            ("Plan- 2026", "Plan- 2026"),
            ("a:b", "a:b"),
            ("1:20", "'1:20'"),
            ("12:30:00", "'12:30:00'"),
            ("<<", "!!str '<<'"),
            ("日本", "日本"),
            ("tab\there", "\"tab\\there\""),
            ("", "''"),
            ("1,000", "'1,000'"),
            ("2026-11-13 10:00", "2026-11-13 10:00"),
            ("a\u{7}b", "\"a\\ab\""),
            ("\"a\"", "'\"a\"'"),
            ("x\n", "'x\n\n  '"),
            ("x\n\n", "\"x\\n\\n\""),
        ] {
            assert_eq!(yaml_scalar(input, 6), expected, "{input:?}");
        }
    }

    /// Psych's output as a sequence item (column 2) and as the `icon`
    /// value (column 6).
    #[test]
    fn long_scalars_fold_like_libyaml() {
        let words = vec!["word"; 25].join(" ");
        let wide = format!("#{}", vec!["ab"; 30].join("  "));
        let cases = [
            (
                words.clone(),
                2,
                "word word word word word word word word word word word word word word word word\n  word word word word word word word word word",
            ),
            (
                format!("a: {words}"),
                2,
                "'a: word word word word word word word word word word word word word word word word\n  word word word word word word word word word'",
            ),
            (
                format!("a: {words}"),
                6,
                "'a: word word word word word word word word word word word word word word word\n  word word word word word word word word word word'",
            ),
            (
                format!("#{words}"),
                6,
                "\"#word word word word word word word word word word word word word word word\n  word word word word word word word word word word\"",
            ),
            (
                wide.clone(),
                2,
                "\"#ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab\n  \\ ab  ab  ab  ab  ab  ab  ab  ab  ab  ab\"",
            ),
            (
                wide,
                6,
                "\"#ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab\n  \\ ab  ab  ab  ab  ab  ab  ab  ab  ab  ab  ab\"",
            ),
        ];
        for (input, column, expected) in cases {
            assert_eq!(
                yaml_scalar(&input, column),
                expected,
                "{input:?} at {column}"
            );
        }
    }

    #[test]
    fn file_names_drop_path_characters() {
        assert_eq!(file_name("Plan: 2026"), "Plan- 2026");
        assert_eq!(file_name("  "), "Untitled");
        assert_eq!(file_name(" .. "), "Untitled");
        assert_eq!(file_name("..."), "Untitled");
        assert_eq!(file_name("a.b"), "a.b");
        assert_eq!(file_name(" a/b "), "a-b");
    }
}
