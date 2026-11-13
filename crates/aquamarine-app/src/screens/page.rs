//! The note screen (docs/behaviour/notes/page-editor.md): one note in read,
//! edit or source mode, saved 800 ms after the last change, with its
//! properties (page-properties.md), "Linked from" (links-and-backlinks.md),
//! conflict copies (conflict-copies.md) and the locked message
//! (encryption/locked-records.md). `page/daily` opens today's daily note
//! (daily-note.md); `page/new` is a note nobody typed in yet.

use std::cell::{Cell, RefCell};
use std::path::Path;
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::links::LinkIndex;
use aquamarine_core::markdown;
use aquamarine_core::notes;
use aquamarine_core::store::{Clock, Collection, Event, NotePage, PageAction, PageEdit, Write};
use aquamarine_kit::Fact;
use aquamarine_kit::editor::{EditorFonts, EditorHost, ItemKind, NoteEditor};
use aquamarine_kit::shortcuts::{BindingHandle, DEFAULTS, Registry, ScopeHandle, ScopeId, ScopeKind};
use slint::{ComponentHandle, ModelRc, SharedString, Timer, TimerMode, VecModel};

use super::{Context, Shown};
use crate::fields::open::{Opening, open_reference};
use crate::fields::values::{TagsInput, ValuePicker, known_categories, known_tags, split_tags};
use crate::route::Route;
use crate::{
    AppStore, AppWindow, Backlink as BacklinkRow, MenuEntry, PageState, PageView, ShellState,
    SystemClock, ToastKind,
};

const AUTOSAVE: Duration = Duration::from_millis(800);
const READ: i32 = 0;
const EDIT: i32 = 1;
const SOURCE: i32 = 2;
/// The route id of a new note whose title is given, from a link to a note
/// that does not exist.
const NEW_TITLED: &str = "new:";

pub fn open(cx: &Context, route: &Route) -> Box<dyn Shown> {
    let target = match route {
        Route::Page(id) => id.clone(),
        _ => String::new(),
    };
    let Some(window) = cx.window.upgrade() else {
        return Box::new(Closed);
    };
    let scope = cx
        .registry
        .scope(ScopeId::GLOBAL, ScopeKind::Screen, "pages")
        .expect("a screen scope nests in the global one");
    let editor_scope = cx
        .registry
        .scope(scope.id(), ScopeKind::TextInput, "editor")
        .expect("a text input scope nests in a screen");
    let state = window.global::<PageState>();
    let tags_window = cx.window.clone();
    let categories_window = cx.window.clone();
    let page = Rc::new(Page {
        window: cx.window.clone(),
        store: cx.store.clone(),
        navigate: cx.navigate.clone(),
        changed: cx.changed.clone(),
        registry: cx.registry.clone(),
        host: EditorHost::install(&window),
        scope,
        editor_scope,
        bindings: RefCell::default(),
        id: RefCell::new(None),
        editor: Cell::new(None),
        mode: Cell::new(READ),
        dirty: Cell::new(false),
        applying: Cell::new(false),
        base: RefCell::new(None),
        links: RefCell::new(LinkIndex::new(&cx.store.pages())),
        backlinks: RefCell::default(),
        conflicts: RefCell::default(),
        timer: Timer::default(),
        tags: TagsInput::new(known_tags(&cx.store), move |on| {
            if let Some(w) = tags_window.upgrade() {
                w.global::<PageState>().set_tags_searching(on);
            }
        }),
        categories: ValuePicker::new(known_categories(&cx.store), move |on| {
            if let Some(w) = categories_window.upgrade() {
                w.global::<PageState>().set_categories_searching(on);
            }
        }),
    });
    state.set_scope(page.scope.id().raw());
    state.set_tags(page.tags.chips());
    state.set_tag_suggestions(page.tags.suggestions());
    state.set_category_suggestions(page.categories.model());
    state.set_save_state(SharedString::new());
    state.set_counts(SharedString::new());
    state.set_conflict(SharedString::new());
    state.set_new_note(false);
    state.set_mode(READ);
    page.bind_shortcuts();
    connect(&page, &window);
    let weak = Rc::downgrade(&page);
    page.host.on_image_request(move |id, src| {
        if let Some(page) = weak.upgrade() {
            page.host.set_image(id, src, load_image(src));
        }
    });

    if target == "daily" {
        page.open_daily();
    } else if target == "new" {
        page.start_new(String::new());
    } else if let Some(title) = target.strip_prefix(NEW_TITLED) {
        page.start_new(title.to_string());
    } else {
        page.show(&target);
    }
    Box::new(Opened(page))
}

/// The window closed before the screen opened.
struct Closed;

impl Shown for Closed {}

struct Opened(Rc<Page>);

impl Shown for Opened {
    fn changed(&self, events: &[Event]) {
        self.0.store_changed(events);
    }

    fn selection(&self) -> String {
        let page = &self.0;
        page.editor
            .get()
            .and_then(|editor| page.host.update(editor, |e| e.selected_text()))
            .unwrap_or_default()
    }
}

impl Drop for Opened {
    fn drop(&mut self) {
        self.0.leave();
    }
}

struct Page {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    navigate: Rc<dyn Fn(Route)>,
    changed: Rc<dyn Fn()>,
    registry: Registry,
    host: EditorHost,
    scope: ScopeHandle,
    editor_scope: ScopeHandle,
    bindings: RefCell<Vec<BindingHandle>>,
    /// `None` for a new note until the first save creates it.
    id: RefCell<Option<String>>,
    editor: Cell<Option<i32>>,
    mode: Cell<i32>,
    /// Changed since the last save.
    dirty: Cell<bool>,
    /// The editor is taking a body that changed elsewhere, which is not an
    /// edit.
    applying: Cell<bool>,
    /// The body the unsaved change started from.
    base: RefCell<Option<String>>,
    links: RefCell<LinkIndex>,
    backlinks: RefCell<Vec<notes::Backlink>>,
    conflicts: RefCell<Vec<String>>,
    timer: Timer,
    tags: TagsInput,
    categories: ValuePicker,
}

enum Clicked {
    Item(usize),
    Link(String),
}

impl Page {
    fn state(&self, f: impl FnOnce(&PageState)) {
        if let Some(window) = self.window.upgrade() {
            f(&window.global::<PageState>());
        }
    }

    fn id(&self) -> Option<String> {
        self.id.borrow().clone()
    }

    fn is_mine(&self, id: &str) -> bool {
        self.id()
            .is_some_and(|mine| self.store.server_id(&mine) == self.store.server_id(id))
    }

    fn set_view(&self, view: PageView) {
        self.state(|s| {
            s.set_view(view);
            s.set_opened(ModelRc::new(VecModel::from(vec![-1])));
        });
    }

    fn set_shell_title(&self, title: &str) {
        if let Some(window) = self.window.upgrade() {
            let title = if title.is_empty() { "Untitled" } else { title };
            window.global::<ShellState>().set_title(title.into());
        }
    }

    /// Navigates once the current callback returns: the next screen sets
    /// PageState's callbacks, which Slint refuses while one of them runs.
    fn go(&self, route: Route) {
        let navigate = self.navigate.clone();
        spawn(async move { navigate(route) });
    }

    fn note(&self, message: &str, kind: ToastKind) {
        self.state(|s| {
            s.set_note(message.into());
            s.set_note_kind(kind);
            s.set_note_requests(s.get_note_requests() + 1);
        });
    }

    fn bind_shortcuts(self: &Rc<Self>) {
        let mut handles = Vec::new();
        let weak = Rc::downgrade(self);
        let next = self
            .registry
            .bind_default(self.scope.id(), "pages.next-mode", move || {
                if let Some(page) = weak.upgrade() {
                    page.next_mode();
                }
            });
        let weak = Rc::downgrade(self);
        let save = self
            .registry
            .bind_default(self.scope.id(), "pages.save", move || {
                if let Some(page) = weak.upgrade() {
                    page.save_now();
                }
            });
        handles.extend(next.ok());
        handles.extend(save.ok());
        for default in DEFAULTS
            .iter()
            .filter(|d| d.kind == ScopeKind::TextInput && d.context == "editor")
        {
            let action = default.action;
            let weak = Rc::downgrade(self);
            let bound = self
                .registry
                .bind_default(self.editor_scope.id(), action, move || {
                    let Some(page) = weak.upgrade() else { return };
                    if let Some(editor) = page.editor.get() {
                        page.host.update(editor, |e| e.run_action(action));
                    }
                });
            handles.extend(bound.ok());
        }
        *self.bindings.borrow_mut() = handles;
    }

    /// Opens note `id`, loading its body first when this device has only
    /// its title.
    fn show(self: &Rc<Self>, id: &str) {
        *self.id.borrow_mut() = Some(id.to_string());
        match self.store.page(id) {
            Some(page) if page.locked() => self.show_locked(),
            Some(page) if page.body().is_some() => {
                let body = page.body().unwrap_or_default().to_string();
                self.start_editor(&page, &body);
            }
            known => {
                if let Some(page) = &known {
                    self.state(|s| s.set_title(page.title().unwrap_or_default().into()));
                }
                self.set_view(PageView::Loading);
                self.load(id.to_string());
            }
        }
    }

    fn load(self: &Rc<Self>, id: String) {
        let store = self.store.clone();
        let weak = Rc::downgrade(self);
        spawn(async move {
            let loaded = store.load_page(&id).await;
            let Some(page) = weak.upgrade() else { return };
            match loaded {
                Ok(note) if note.locked() => page.show_locked(),
                Ok(note) => {
                    let body = note.body().unwrap_or_default().to_string();
                    page.start_editor(&note, &body);
                }
                Err(e) if e.status == 404 => page.set_view(PageView::Deleted),
                Err(e) => {
                    page.state(|s| s.set_problem(e.message.as_str().into()));
                    page.set_view(PageView::Failed);
                }
            }
        });
    }

    fn show_locked(&self) {
        self.state(|s| s.set_title(SharedString::new()));
        self.set_shell_title("");
        self.set_view(PageView::Locked);
    }

    /// A note that is made by the first save; one left blank is never made.
    fn start_new(self: &Rc<Self>, title: String) {
        self.state(|s| {
            s.set_title(title.as_str().into());
            s.set_new_note(true);
            s.set_mode(EDIT);
        });
        self.mode.set(EDIT);
        self.set_shell_title(if title.is_empty() { "New note" } else { &title });
        self.add_editor("");
        self.show_fields("");
        self.show_counts("");
        self.state(|s| s.set_actions(ModelRc::new(VecModel::from(Vec::<MenuEntry>::new()))));
        self.focus_text_unless_new();
    }

    fn start_editor(self: &Rc<Self>, note: &NotePage, body: &str) {
        let title = note.title().unwrap_or_default().to_string();
        self.state(|s| s.set_title(title.as_str().into()));
        self.set_shell_title(&title);
        self.add_editor(body);
        self.show_fields(body);
        self.show_counts(body);
        self.show_links();
        self.show_actions();
    }

    fn add_editor(self: &Rc<Self>, body: &str) {
        let mut editor = NoteEditor::new(body, EditorFonts::default(), Rc::default());
        let weak = Rc::downgrade(self);
        editor.on_edit(move |_| {
            if let Some(page) = weak.upgrade() {
                page.edited();
            }
        });
        let id = self.host.add(editor);
        if let Some(window) = self.window.upgrade() {
            self.host.apply_theme(&window);
        }
        self.host
            .set_shortcuts(id, self.registry.clone(), self.editor_scope.id());
        self.host
            .update(id, |e| e.set_source_mode(self.mode.get() == SOURCE));
        self.editor.set(Some(id));
        self.state(|s| {
            s.set_view(PageView::Note);
            s.set_opened(ModelRc::new(VecModel::from(vec![id])));
        });
    }

    fn focus_text_unless_new(&self) {
        let new = self.id.borrow().is_none();
        if !new && self.mode.get() != READ {
            self.state(|s| s.set_focus_requests(s.get_focus_requests() + 1));
        }
    }

    fn source(&self) -> Option<String> {
        let editor = self.editor.get()?;
        self.host.update(editor, |e| e.source().to_string())
    }

    /// The text or the title changed.
    fn edited(self: &Rc<Self>) {
        if self.applying.get() {
            return;
        }
        if !self.dirty.replace(true) {
            *self.base.borrow_mut() = self.id().and_then(|id| self.store.page_base(&id));
        }
        self.state(|s| s.set_save_state("Editing".into()));
        let weak = Rc::downgrade(self);
        self.timer.start(TimerMode::SingleShot, AUTOSAVE, move || {
            if let Some(page) = weak.upgrade() {
                page.save_now();
            }
        });
    }

    /// Writes the change to the store; true when there was one.
    fn save(&self) -> bool {
        self.timer.stop();
        if !self.dirty.replace(false) {
            return false;
        }
        let Some(body) = self.source() else {
            return false;
        };
        let mut title = String::new();
        self.state(|s| title = s.get_title().to_string());
        let id = self.id();
        match id {
            None if title.trim().is_empty() && body.trim().is_empty() => return false,
            None => {
                let created = self.store.write(Write::CreatePage {
                    id: String::new(),
                    page_kind: "page".into(),
                    parent_id: None,
                    title: title.clone(),
                    body: body.clone(),
                });
                *self.id.borrow_mut() = created;
            }
            Some(id) => {
                self.store.write(Write::UpdatePage {
                    id,
                    edit: PageEdit {
                        title: Some(title.clone()),
                        body: Some(body.clone()),
                        base: self.base.take(),
                        ..PageEdit::default()
                    },
                });
            }
        }
        self.set_shell_title(&title);
        self.state(|s| s.set_save_state("Saved".into()));
        self.show_counts(&body);
        true
    }

    fn save_now(&self) {
        if self.save() {
            (self.changed)();
            self.show_actions();
        }
    }

    /// Saves, then closes the editor. The shell is mid-navigation, so the
    /// models hear of the write once it is done.
    fn leave(&self) {
        let wrote = self.save();
        if let Some(editor) = self.editor.take() {
            self.host.remove(editor);
        }
        if wrote {
            let changed = self.changed.clone();
            spawn(async move { changed() });
        }
    }

    fn next_mode(&self) {
        if self.editor.get().is_some() {
            self.set_mode((self.mode.get() + 1) % 3);
        }
    }

    fn set_mode(&self, mode: i32) {
        self.save_now();
        self.mode.set(mode);
        if let Some(editor) = self.editor.get() {
            self.host.update(editor, |e| e.set_source_mode(mode == SOURCE));
        }
        self.state(|s| s.set_mode(mode));
        if let Some(body) = self.source() {
            self.show_fields(&body);
        }
        self.show_links();
        if mode != READ {
            self.state(|s| s.set_focus_requests(s.get_focus_requests() + 1));
        }
    }

    /// A click on the text in read mode opens the link or reference under
    /// it.
    fn read_clicked(&self, x: f32, y: f32) {
        let Some(editor) = self.editor.get() else {
            return;
        };
        let clicked = self
            .host
            .update(editor, |e| {
                let y = y + e.scroll();
                let pill = e.items().into_iter().find(|item| {
                    item.kind == ItemKind::Reference
                        && (item.rect.x..item.rect.x + item.rect.w).contains(&x)
                        && (item.rect.y..item.rect.y + item.rect.h).contains(&y)
                });
                if let Some(pill) = pill {
                    return Some(Clicked::Item(pill.at));
                }
                let (at, _) = e.hit(x, y);
                e.link_at(at).map(Clicked::Link)
            })
            .flatten();
        match clicked {
            Some(Clicked::Item(at)) => {
                let source = self.source().unwrap_or_default();
                let doc = markdown::parse(&source);
                if let Some(link) = doc.wikilinks().iter().find(|w| w.range.start == at) {
                    self.open_wikilink(&link.title);
                } else if let Some(link) = doc.markdown_links().iter().find(|l| l.range.start == at)
                {
                    self.open_url(&link.url);
                }
            }
            Some(Clicked::Link(url)) => self.open_url(&url),
            None => {}
        }
    }

    /// The note the link names, or a new one titled with it.
    fn open_wikilink(&self, title: &str) {
        let target = self.links.borrow().resolve(title).map(str::to_string);
        match target {
            Some(id) => self.go(Route::Page(id)),
            None => self.go(Route::Page(format!("{NEW_TITLED}{title}"))),
        }
    }

    fn open_url(&self, url: &str) {
        let Some(reference) = url.strip_prefix("aquamarine:") else {
            self.note("Web links do not open from the app yet.", ToastKind::Info);
            return;
        };
        match open_reference(reference, "", &[], &[]) {
            Some(Opening::Route(route)) => self.go(route),
            Some(Opening::Task(_) | Opening::Event(_)) => {
                self.note("Tasks and events do not open from notes yet.", ToastKind::Info)
            }
            Some(Opening::Notice(message)) => self.note(&message, ToastKind::Info),
            None => {}
        }
    }

    /// The tag, category and date fields, and the properties read mode
    /// lists, from the frontmatter of `body`.
    fn show_fields(&self, body: &str) {
        let doc = markdown::parse(body);
        let front = doc.frontmatter();
        let get = |key: &str| front.and_then(|f| f.get(key)).unwrap_or_default().to_string();
        self.tags.set(split_tags(&get("tags")));
        self.tags.set_known(known_tags(&self.store));
        self.categories.set_known(known_categories(&self.store));
        let facts: Vec<Fact> = front
            .map(|f| f.properties.as_slice())
            .unwrap_or_default()
            .iter()
            .filter(|(_, value)| !value.trim().is_empty())
            .map(|(term, value)| Fact {
                term: term.as_str().into(),
                value: value.as_str().into(),
            })
            .collect();
        self.state(|s| {
            s.set_category(get("category").into());
            s.set_date(get("date").into());
            s.set_properties(ModelRc::new(VecModel::from(facts)));
        });
    }

    fn show_counts(&self, body: &str) {
        let words = word_count(body);
        let characters = body.chars().count();
        let backlinks = self.backlinks.borrow().len();
        let mut counts = format!(
            "{words} {} · {characters} {}",
            plural(words, "word", "words"),
            plural(characters, "character", "characters")
        );
        if backlinks > 0 {
            counts.push_str(&format!(
                " · {backlinks} {}",
                plural(backlinks, "backlink", "backlinks")
            ));
        }
        self.state(|s| s.set_counts(counts.into()));
    }

    /// "Linked from" and the conflict copies.
    fn show_links(&self) {
        let Some(id) = self.id() else { return };
        let backlinks = notes::backlinks(&self.store, &self.links.borrow(), &id);
        let rows: Vec<BacklinkRow> = backlinks
            .iter()
            .map(|b| BacklinkRow {
                title: if b.title.is_empty() {
                    "Untitled".into()
                } else {
                    b.title.as_str().into()
                },
                kind: "Note".into(),
            })
            .collect();
        *self.backlinks.borrow_mut() = backlinks;
        let copies = notes::conflict_copies(&self.store, &id);
        let newest = copies
            .first()
            .and_then(|c| c.title())
            .unwrap_or_default()
            .to_string();
        *self.conflicts.borrow_mut() = copies.iter().map(|c| c.id().to_string()).collect();
        self.state(|s| {
            s.set_backlinks(ModelRc::new(VecModel::from(rows)));
            s.set_conflict(newest.into());
        });
        if let Some(body) = self.source() {
            self.show_counts(&body);
        }
    }

    fn show_actions(&self) {
        let Some(page) = self.id().and_then(|id| self.store.page(&id)) else {
            return;
        };
        let favorite = if page.fields.favorite {
            "Remove from favorites"
        } else {
            "Add to favorites"
        };
        let entry = |id: &str, label: &str| MenuEntry {
            id: id.into(),
            label: label.into(),
            ..MenuEntry::default()
        };
        let mut actions = vec![
            entry("favorite", favorite),
            entry("duplicate", "Duplicate page"),
            entry("daily", "Daily note"),
        ];
        if page.fields.archived_at.is_some() {
            actions.push(entry("restore", "Restore page"));
        } else if page.is_note() {
            let live = page.fields.publication.as_ref().is_some_and(|p| p.live);
            let label = if live { "Publish settings" } else { "Publish page" };
            actions.push(entry("publish", label));
        }
        self.state(|s| s.set_actions(ModelRc::new(VecModel::from(actions))));
    }

    fn action_chosen(self: &Rc<Self>, action: &str) {
        match action {
            "favorite" | "restore" => {
                let Some(id) = self.id() else { return };
                let action = if action == "favorite" {
                    PageAction::Favorite
                } else {
                    PageAction::Restore
                };
                self.store.write(Write::Page { id, action });
                (self.changed)();
                self.show_actions();
            }
            "duplicate" => self.duplicate(),
            "daily" => self.go(Route::Page("daily".into())),
            "publish" => {
                self.save_now();
                let (Some(id), Some(window)) = (self.id(), self.window.upgrade()) else {
                    return;
                };
                crate::publish::open(&window, self.store.clone(), self.changed.clone(), id);
            }
            _ => {}
        }
    }

    /// Uses the note as a template: the copy opens in its place
    /// (docs/behaviour/notes/templates.md).
    fn duplicate(self: &Rc<Self>) {
        self.save_now();
        let Some(id) = self.id() else { return };
        let store = self.store.clone();
        let weak = Rc::downgrade(self);
        spawn(async move {
            let today = match store.today(None).await {
                Ok(today) => today.date,
                Err(_) => utc_date(SystemClock.now_ms()),
            };
            let copy = store.duplicate_note(&id, &today).await;
            let Some(page) = weak.upgrade() else { return };
            match copy {
                Ok(copy) => {
                    (page.changed)();
                    (page.navigate)(Route::Page(copy.id().to_string()));
                }
                Err(e) => page.note(&e.message, ToastKind::Error),
            }
        });
    }

    /// Finds or makes today's note, then shows it in this tab.
    fn open_daily(self: &Rc<Self>) {
        self.state(|s| s.set_title("Daily note".into()));
        self.set_shell_title("Daily note");
        self.set_view(PageView::Loading);
        let store = self.store.clone();
        let weak = Rc::downgrade(self);
        spawn(async move {
            let today = store.today(None).await.ok().map(|t| t.date);
            let daily = store.open_daily_note(today.as_deref()).await;
            let Some(page) = weak.upgrade() else { return };
            match daily {
                Ok(daily) => {
                    (page.changed)();
                    if daily.unreachable {
                        page.note(
                            "The server could not be reached, so today's note was made on this device. It is sent when you are back online.",
                            ToastKind::Warning,
                        );
                    }
                    (page.navigate)(Route::Page(daily.page.id().to_string()));
                }
                Err(e) => {
                    page.state(|s| s.set_problem(e.message.as_str().into()));
                    page.set_view(PageView::Failed);
                }
            }
        });
    }

    /// Writes the tag, category and date fields into the frontmatter, as a
    /// change to the text.
    fn properties_changed(&self) {
        let Some(editor) = self.editor.get() else {
            return;
        };
        let mut category = String::new();
        let mut date = String::new();
        self.state(|s| {
            category = s.get_category().to_string();
            date = s.get_date().to_string();
        });
        let tags = self.tags.tags();
        self.host.update(editor, |e| {
            let source = e.source().to_string();
            let (len, block) = frontmatter_with(
                &source,
                &[
                    ("tags", Property::List(&tags)),
                    ("category", Property::Text(&category)),
                    ("date", Property::Text(&date)),
                ],
            );
            if source[..len] != block {
                e.replace(0..len, &block);
            }
        });
    }

    fn store_changed(&self, events: &[Event]) {
        self.links.borrow_mut().apply(&self.store, events);
        let Some(id) = self.id() else { return };
        let mut mine = false;
        for event in events {
            match event {
                Event::Changed {
                    collection: Collection::Pages,
                    id: changed,
                } if self.is_mine(changed) => mine = true,
                Event::Reloaded => mine = true,
                Event::Removed {
                    collection: Collection::Pages,
                    id: removed,
                } if self.is_mine(removed) => {
                    self.timer.stop();
                    self.dirty.set(false);
                    self.state(|s| s.set_view(PageView::Deleted));
                    return;
                }
                Event::Refused { message } if self.dirty.get() || self.saved() => {
                    self.state(|s| s.set_save_state("Not saved".into()));
                    self.note(message, ToastKind::Error);
                }
                _ => {}
            }
        }
        if mine && !self.dirty.get() {
            self.take_remote(&id);
        }
        self.show_links();
    }

    fn saved(&self) -> bool {
        let mut saved = false;
        self.state(|s| saved = s.get_save_state() == "Saved");
        saved
    }

    /// Shows a body or title that changed elsewhere, while nothing typed
    /// here waits to be saved.
    fn take_remote(&self, id: &str) {
        let Some(page) = self.store.page(id) else {
            return;
        };
        if page.locked() {
            return;
        }
        if let Some(title) = page.title() {
            self.state(|s| {
                if s.get_title() != title {
                    s.set_title(title.into());
                }
            });
            self.set_shell_title(title);
        }
        self.show_actions();
        let (Some(body), Some(editor)) = (page.body().map(str::to_string), self.editor.get())
        else {
            return;
        };
        if self.source().as_deref() == Some(body.as_str()) {
            return;
        }
        self.applying.set(true);
        self.host.update(editor, |e| {
            let len = e.source().len();
            e.replace(0..len, &body);
        });
        self.applying.set(false);
        self.show_fields(&body);
        self.show_counts(&body);
    }
}

fn connect(page: &Rc<Page>, window: &AppWindow) {
    let state = window.global::<PageState>();
    let weak = Rc::downgrade(page);
    state.on_title_edited(move |_| {
        if let Some(page) = weak.upgrade() {
            page.edited();
        }
    });
    let weak = Rc::downgrade(page);
    state.on_mode_chosen(move |mode| {
        if let Some(page) = weak.upgrade() {
            page.set_mode(mode);
        }
    });
    let weak = Rc::downgrade(page);
    state.on_read_clicked(move |x, y| {
        if let Some(page) = weak.upgrade() {
            page.read_clicked(x, y);
        }
    });
    let weak = Rc::downgrade(page);
    state.on_action_chosen(move |action| {
        if let Some(page) = weak.upgrade() {
            page.action_chosen(&action);
        }
    });
    let weak = Rc::downgrade(page);
    state.on_tag_query(move |text| {
        if let Some(page) = weak.upgrade() {
            page.tags.query(&text);
        }
    });
    let weak = Rc::downgrade(page);
    state.on_tag_picked(move |index| {
        let Some(page) = weak.upgrade() else { return };
        if usize::try_from(index).is_ok_and(|i| page.tags.picked(i)) {
            page.properties_changed();
        }
    });
    let weak = Rc::downgrade(page);
    state.on_tag_added(move |text| {
        let Some(page) = weak.upgrade() else { return };
        if page.tags.added(&text) {
            page.properties_changed();
        }
    });
    let weak = Rc::downgrade(page);
    state.on_tag_removed(move |index| {
        let Some(page) = weak.upgrade() else { return };
        if usize::try_from(index).is_ok_and(|i| page.tags.removed(i)) {
            page.properties_changed();
        }
    });
    let weak = Rc::downgrade(page);
    state.on_category_query(move |text| {
        if let Some(page) = weak.upgrade() {
            page.categories.query(&text);
        }
    });
    let weak = Rc::downgrade(page);
    state.on_category_edited(move |_| {
        if let Some(page) = weak.upgrade() {
            page.properties_changed();
        }
    });
    let weak = Rc::downgrade(page);
    state.on_date_edited(move |_| {
        if let Some(page) = weak.upgrade() {
            page.properties_changed();
        }
    });
    let weak = Rc::downgrade(page);
    state.on_backlink_opened(move |index| {
        let Some(page) = weak.upgrade() else { return };
        let id = usize::try_from(index)
            .ok()
            .and_then(|i| page.backlinks.borrow().get(i).map(|b| b.id.clone()));
        if let Some(id) = id {
            page.go(Route::Page(id));
        }
    });
    let weak = Rc::downgrade(page);
    state.on_conflict_opened(move || {
        let Some(page) = weak.upgrade() else { return };
        let copy = page.conflicts.borrow().first().cloned();
        if let Some(copy) = copy {
            page.go(Route::Page(copy));
        }
    });
}

/// An image line's picture. Only files on this device load; the server's
/// attachments and web addresses show the failed placeholder.
fn load_image(src: &str) -> Option<slint::Image> {
    let path = Path::new(src.strip_prefix("file://").unwrap_or(src));
    if !path.is_absolute() {
        return None;
    }
    slint::Image::load_from_path(path).ok()
}

enum Property<'a> {
    Text(&'a str),
    List(&'a [String]),
}

/// The frontmatter block of `source` with `patch` set, and the length of
/// the block it replaces at the start. A list is written `[a, b]`, an empty
/// value removes its key, and other keys keep their lines. With no key
/// left the block is empty. As `setProperties` in the web client's
/// `markdown.ts`.
fn frontmatter_with(source: &str, patch: &[(&str, Property<'_>)]) -> (usize, String) {
    let doc = markdown::parse(source);
    let raw = doc.frontmatter().map_or("", |f| f.raw.as_str());
    let mut kept: Vec<&str> = Vec::new();
    let mut keeping = false;
    for line in raw.split('\n') {
        if line.trim().is_empty() || line.starts_with("---") {
            continue;
        }
        let item = line.starts_with([' ', '\t']) && line.trim_start().starts_with('-');
        if item {
            if keeping {
                kept.push(line);
            }
            continue;
        }
        let key = line
            .split_once(':')
            .map(|(key, _)| key.trim())
            .filter(|key| !key.is_empty());
        let Some(key) = key else { continue };
        keeping = !patch.iter().any(|(k, _)| *k == key);
        if keeping {
            kept.push(line);
        }
    }
    let mut lines: Vec<String> = kept.into_iter().map(str::to_string).collect();
    for (key, value) in patch {
        match value {
            Property::Text(text) if !text.trim().is_empty() => {
                lines.push(format!("{key}: {}", text.trim()));
            }
            Property::List(items) if items.iter().any(|i| !i.is_empty()) => {
                let items: Vec<&str> = items
                    .iter()
                    .map(String::as_str)
                    .filter(|i| !i.is_empty())
                    .collect();
                lines.push(format!("{key}: [{}]", items.join(", ")));
            }
            _ => {}
        }
    }
    let block = if lines.is_empty() {
        String::new()
    } else {
        format!("---\n{}\n---\n", lines.join("\n"))
    };
    (raw.len(), block)
}

/// Words outside the frontmatter, a link counting as the text it shows.
fn word_count(source: &str) -> usize {
    let doc = markdown::parse(source);
    let mut text = String::new();
    let mut at = doc.body_offset();
    for link in doc.wikilinks() {
        if link.range.start < at {
            continue;
        }
        text.push_str(&source[at..link.range.start]);
        text.push(' ');
        text.push_str(link.text());
        text.push(' ');
        at = link.range.end;
    }
    text.push_str(&source[at..]);
    text.split_whitespace().count()
}

fn plural<'a>(n: usize, one: &'a str, many: &'a str) -> &'a str {
    if n == 1 { one } else { many }
}

/// The UTC date of `ms`, for a duplicate made while the workspace's date
/// cannot be read.
fn utc_date(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}")
}

fn spawn(future: impl std::future::Future<Output = ()> + 'static) {
    if let Err(e) = slint::spawn_local(future) {
        eprintln!("aquamarine: could not start a task: {e}");
    }
}
