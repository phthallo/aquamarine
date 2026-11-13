//! References from a note to a record, written `[@Anna](aquamarine:people/<id>)`
//! (docs/behaviour/extensions/reference-picker.md). [`ReferencePicker`]
//! follows the text before the cursor, opens on a claimed prefix or keyword,
//! and gives back the Markdown to insert; the screen runs the searches it
//! asks for and shows it in a `ReferenceMenu`.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use aquamarine_core::links::{CORE, CoreKind};
use aquamarine_core::store::{Clock, Keys, Storage, Store, Transport};
use aquamarine_kit::{IconName, RowItem};
use slint::{ModelRc, VecModel};

use super::notes::find_notes;
use super::{SUGGESTIONS, hit};

/// The characters an extension may claim; none of them starts other
/// Markdown.
pub const PREFIXES: &str = "@%&^~$!";

/// The longest name typed after a trigger that still opens the list.
const MAX_QUERY: usize = 40;

/// What a kind of record lets notes refer to it with.
#[derive(Clone, Debug, PartialEq)]
pub struct Claim {
    pub extension_id: String,
    pub extension_name: String,
    /// One of [`PREFIXES`], or "" for the app's own notes, tasks and events,
    /// which are referred to by keyword only.
    pub prefix: String,
    /// Opens the list as "<keyword>:", ignoring case.
    pub keyword: Option<String>,
    pub icon: IconName,
    /// The extension view that shows a record.
    pub view: String,
}

impl Claim {
    fn triggered_by(&self, trigger: &str) -> bool {
        (!self.prefix.is_empty() && self.prefix == trigger)
            || self
                .keyword
                .as_ref()
                .is_some_and(|k| trigger.strip_suffix(':') == Some(k.as_str()))
    }
}

/// "note:", "task:" and "event:".
pub fn core_claims() -> Vec<Claim> {
    [
        ("note", "Notes", IconName::File),
        ("task", "Tasks", IconName::Check),
        ("event", "Calendar", IconName::Calendar),
    ]
    .into_iter()
    .map(|(keyword, name, icon)| Claim {
        extension_id: CORE.into(),
        extension_name: name.into(),
        prefix: String::new(),
        keyword: Some(keyword.into()),
        icon,
        view: String::new(),
    })
    .collect()
}

/// A trigger being typed: a prefix such as "@", or a keyword such as
/// "people:" (lower case), then the start of a name.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Typed {
    pub trigger: String,
    pub query: String,
    /// Bytes from the trigger to the cursor.
    pub len: usize,
}

/// The trigger at the end of `before`, the text from the start of the line
/// to the cursor. It starts the text or follows a space or "(", and is
/// followed by up to 40 characters with no space or bracket.
pub fn typed_reference(before: &str, claims: &[Claim]) -> Option<Typed> {
    let start = before
        .char_indices()
        .rev()
        .find(|(_, c)| c.is_whitespace() || *c == '(')
        .map_or(0, |(i, c)| i + c.len_utf8());
    let token = &before[start..];
    let named = |name: &str, stops: &str| {
        name.chars().count() <= MAX_QUERY
            && !name
                .chars()
                .any(|c| "[]()".contains(c) || stops.contains(c))
    };

    let prefixes: String = claims
        .iter()
        .filter_map(|c| c.prefix.chars().next())
        .collect();
    if let Some(first) = token.chars().next()
        && prefixes.contains(first)
    {
        let query = &token[first.len_utf8()..];
        if named(query, &prefixes) {
            return Some(Typed {
                trigger: first.to_string(),
                query: query.to_string(),
                len: token.len(),
            });
        }
    }

    let (word, query) = token.split_once(':')?;
    let keyword = word.to_lowercase();
    let claimed = claims
        .iter()
        .any(|c| c.keyword.as_deref() == Some(keyword.as_str()));
    (claimed && named(query, "")).then(|| Typed {
        trigger: format!("{keyword}:"),
        query: query.to_string(),
        len: token.len(),
    })
}

/// The Markdown of a reference: the label is the prefix and the title on
/// one line, with brackets and backslashes escaped.
pub fn reference_markdown(
    prefix: &str,
    title: &str,
    extension_id: &str,
    record_id: &str,
) -> String {
    let title = title
        .split(['\r', '\n'])
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut label = String::new();
    for c in format!("{prefix}{}", title.trim()).chars() {
        if matches!(c, '[' | ']' | '\\') {
            label.push('\\');
        }
        label.push(c);
    }
    format!("[{label}](aquamarine:{extension_id}/{record_id})")
}

/// A record a search found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Match {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    /// The label to save in place of the title, such as the kind of record
    /// when a plain note links an encrypted one.
    pub saved: Option<String>,
}

/// The app's own notes or tasks on this device whose title contains
/// `query`, with ids written "<kind>-<id>". `page` is the note being
/// edited, which is not offered. Events are not kept on the device, so the
/// screen finds those itself.
pub fn core_matches<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
    kind: CoreKind,
    query: &str,
    page: Option<&str>,
) -> Vec<Match> {
    let found = |id: String, title: String, subtitle: String| Match {
        id,
        title,
        subtitle,
        saved: None,
    };
    match kind {
        CoreKind::Note => find_notes(store, query, page)
            .into_iter()
            .map(|n| found(format!("note-{}", n.id), n.title, n.folder))
            .collect(),
        CoreKind::Task => {
            let needle = query.trim().to_lowercase();
            store
                .tasks()
                .into_iter()
                .filter(|t| t.status != "done" && !t.title.is_empty() && hit(&t.title, &needle))
                .take(SUGGESTIONS)
                .map(|t| found(format!("task-{}", t.id), t.title, String::new()))
                .collect()
        }
        CoreKind::Event => Vec::new(),
    }
}

/// A search the screen runs, then hands to [`ReferencePicker::answer`].
#[derive(Clone, Debug, PartialEq)]
pub struct Search {
    pub claim: Claim,
    pub query: String,
    pub ticket: u64,
}

/// Markdown to put in place of the typed trigger, between byte offsets
/// `from` and `to` of the document.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Insert {
    pub from: usize,
    pub to: usize,
    pub text: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Key {
    Up,
    Down,
    Enter,
    Tab,
    Escape,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Outcome {
    /// The editor handles the key.
    Ignored,
    Handled,
    /// A kind of record was chosen; run this search.
    Search(Search),
    Insert(Insert),
}

/// What a `ReferenceMenu` shows, besides its rows.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MenuView {
    pub open: bool,
    pub label: String,
    pub heading: String,
    pub empty_text: String,
    pub searching: bool,
    pub active: i32,
}

struct Open {
    trigger: String,
    query: String,
    from: usize,
    to: usize,
    /// The claim chosen when several claim the trigger.
    chosen: Option<Claim>,
    results: Vec<Match>,
    searching: bool,
    index: usize,
    /// The person moved through the rows with the arrow keys.
    moved: bool,
}

pub struct ReferencePicker {
    claims: Vec<Claim>,
    open: RefCell<Option<Open>>,
    /// Escape closes the list until the person types somewhere else.
    dismissed_at: Cell<Option<usize>>,
    asked: Cell<u64>,
    rows: Rc<VecModel<RowItem>>,
}

impl ReferencePicker {
    /// `claims`: the app's own and those of the extensions that are on.
    pub fn new(claims: Vec<Claim>) -> ReferencePicker {
        ReferencePicker {
            claims,
            open: RefCell::default(),
            dismissed_at: Cell::default(),
            asked: Cell::default(),
            rows: Rc::new(VecModel::default()),
        }
    }

    pub fn rows(&self) -> ModelRc<RowItem> {
        ModelRc::from(self.rows.clone())
    }

    pub fn view(&self) -> MenuView {
        let open = self.open.borrow();
        let Some(o) = open.as_ref() else {
            return MenuView::default();
        };
        let (label, heading, empty_text) = match self.claim_of(o) {
            Some(claim) => (
                format!("{} records", claim.extension_name),
                String::new(),
                if o.query.is_empty() {
                    "Type a name".to_string()
                } else {
                    format!("No {} match", claim.extension_name)
                },
            ),
            None => (
                "Refer to".to_string(),
                format!("Several kinds of record use {}. Which one?", o.trigger),
                String::new(),
            ),
        };
        MenuView {
            open: true,
            label,
            heading,
            empty_text,
            searching: o.searching,
            active: o.index as i32,
        }
    }

    /// After every edit or cursor move: `before` is the text from the start
    /// of the cursor's line or block to the cursor, `None` when the cursor
    /// is in code or a link; `cursor` is its byte offset in the document.
    pub fn update(&self, before: Option<&str>, cursor: usize) -> Option<Search> {
        let typed = before.and_then(|b| typed_reference(b, &self.claims));
        let from = typed.as_ref().map(|t| cursor.saturating_sub(t.len));
        if from != self.dismissed_at.get() {
            self.dismissed_at.set(None);
        }
        let (Some(typed), Some(from)) = (typed, from) else {
            self.close();
            return None;
        };
        if self.dismissed_at.get() == Some(from) {
            self.close();
            return None;
        }
        let search = {
            let mut open = self.open.borrow_mut();
            let same = open
                .as_ref()
                .is_some_and(|o| o.from == from && o.trigger == typed.trigger);
            if !same {
                *open = Some(Open {
                    trigger: typed.trigger.clone(),
                    query: String::new(),
                    from,
                    to: cursor,
                    chosen: None,
                    results: Vec::new(),
                    searching: false,
                    index: 0,
                    moved: false,
                });
            }
            let o = open.as_mut().expect("opened above");
            let changed = !same || o.query != typed.query;
            o.query = typed.query;
            o.to = cursor;
            match self.claim_of(o) {
                Some(claim) if changed => Some(self.ask(o, claim)),
                _ => None,
            }
        };
        self.refresh();
        search
    }

    /// The answer to `ticket`; an answer to an older search is dropped.
    pub fn answer(&self, ticket: u64, mut found: Vec<Match>) {
        if ticket != self.asked.get() {
            return;
        }
        if let Some(o) = self.open.borrow_mut().as_mut() {
            found.truncate(SUGGESTIONS);
            o.results = found;
            o.searching = false;
            o.index = 0;
        }
        self.refresh();
    }

    /// A key pressed in the editor while the list may be open.
    pub fn key(&self, key: Key) -> Outcome {
        let (count, bare, index) = {
            let open = self.open.borrow();
            let Some(o) = open.as_ref() else {
                return Outcome::Ignored;
            };
            // "Note:" also starts ordinary sentences.
            let bare = o.trigger.ends_with(':') && o.query.is_empty() && !o.moved;
            (self.row_count(o), bare, o.index)
        };
        match key {
            Key::Escape => {
                self.dismissed_at
                    .set(self.open.borrow().as_ref().map(|o| o.from));
                self.close();
                Outcome::Handled
            }
            Key::Up | Key::Down if count > 0 => {
                if let Some(o) = self.open.borrow_mut().as_mut() {
                    o.moved = true;
                    o.index = if key == Key::Down {
                        (o.index + 1) % count
                    } else {
                        (o.index + count - 1) % count
                    };
                }
                self.refresh();
                Outcome::Handled
            }
            Key::Enter | Key::Tab if count > 0 && !bare => self.pick(index),
            _ => Outcome::Ignored,
        }
    }

    /// Row `index` chosen, by key or click: a kind of record while several
    /// claim the trigger, else a record to insert.
    pub fn pick(&self, index: usize) -> Outcome {
        let outcome = {
            let mut open = self.open.borrow_mut();
            let Some(o) = open.as_mut() else {
                return Outcome::Ignored;
            };
            match self.claim_of(o) {
                None => {
                    let Some(claim) = self.claims_for(&o.trigger).get(index).map(|c| (*c).clone())
                    else {
                        return Outcome::Ignored;
                    };
                    o.chosen = Some(claim.clone());
                    o.index = 0;
                    Outcome::Search(self.ask(o, claim))
                }
                Some(claim) => {
                    let Some(found) = o.results.get(index) else {
                        return Outcome::Ignored;
                    };
                    let title = found.saved.as_deref().unwrap_or(&found.title);
                    Outcome::Insert(Insert {
                        from: o.from,
                        to: o.to,
                        text: reference_markdown(
                            &claim.prefix,
                            title,
                            &claim.extension_id,
                            &found.id,
                        ),
                    })
                }
            }
        };
        if matches!(outcome, Outcome::Insert(_)) {
            self.close();
        } else {
            self.refresh();
        }
        outcome
    }

    pub fn close(&self) {
        if self.open.borrow_mut().take().is_some() {
            self.rows.set_vec(Vec::new());
        }
    }

    fn claims_for(&self, trigger: &str) -> Vec<&Claim> {
        self.claims
            .iter()
            .filter(|c| c.triggered_by(trigger))
            .collect()
    }

    /// The claim being searched: the only one for the trigger, or the one
    /// chosen.
    fn claim_of(&self, o: &Open) -> Option<Claim> {
        match self.claims_for(&o.trigger).as_slice() {
            [only] => Some((*only).clone()),
            _ => o.chosen.clone(),
        }
    }

    fn row_count(&self, o: &Open) -> usize {
        match self.claim_of(o) {
            Some(_) => o.results.len(),
            None => self.claims_for(&o.trigger).len(),
        }
    }

    fn ask(&self, o: &mut Open, claim: Claim) -> Search {
        let ticket = self.asked.get() + 1;
        self.asked.set(ticket);
        o.searching = true;
        Search {
            claim,
            query: o.query.clone(),
            ticket,
        }
    }

    fn refresh(&self) {
        let open = self.open.borrow();
        let Some(o) = open.as_ref() else {
            return;
        };
        let rows: Vec<RowItem> = match self.claim_of(o) {
            Some(claim) => o
                .results
                .iter()
                .map(|m| {
                    let title = if claim.icon == IconName::None {
                        format!("{}{}", claim.prefix, m.title)
                    } else {
                        m.title.clone()
                    };
                    row(&title, &m.subtitle, claim.icon)
                })
                .collect(),
            None => self
                .claims_for(&o.trigger)
                .iter()
                .map(|c| row(&c.extension_name, "", c.icon))
                .collect(),
        };
        self.rows.set_vec(rows);
    }
}

fn row(title: &str, subtitle: &str, icon: IconName) -> RowItem {
    RowItem {
        title: title.into(),
        subtitle: subtitle.into(),
        icon,
        ..RowItem::default()
    }
}
