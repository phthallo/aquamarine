//! The Theme tab's editor and saved themes (docs/behaviour/settings/theme.md),
//! in ui/settings/theme.slint. Every change is one preference write, queued
//! like the other tabs' controls; the theme on screen follows it at once.
//! Theme files go in and out as text in a dialog: the app has no file
//! picker or clipboard access yet.

use std::cell::RefCell;
use std::rc::Rc;

use aquamarine_core::store::Write;
use aquamarine_kit::OptionItem;
use aquamarine_kit::theme::{self, Scheme};
use serde_json::{Map, Value};
use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel};

use super::{note, spawn};
use crate::fields::{Ask, confirm};
use crate::look::{self, Snapshot, TOKENS};
use crate::screens::Context;
use crate::{
    AppStore, AppWindow, CssRuleRow, SavedThemeRow, ShellState, ThemeState, ThemeTokenRow,
    ToastKind,
};

/// Fills the tab and keeps it current until the next `fill`.
pub(super) fn fill(window: &AppWindow, cx: &Context) -> Rc<Editor> {
    let editor = Rc::new(Editor {
        window: window.as_weak(),
        store: cx.store.clone(),
        changed: cx.changed.clone(),
        tokens: Rc::new(VecModel::default()),
        drawn: RefCell::default(),
    });
    let g = window.global::<ThemeState>();
    g.set_tokens(ModelRc::from(editor.tokens.clone()));
    g.set_name(SharedString::new());
    bind(&editor, &g);
    window
        .global::<ShellState>()
        .set_css_carried(SharedString::new());
    editor.redraw();
    editor
}

pub(super) struct Editor {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    changed: Rc<dyn Fn()>,
    tokens: Rc<VecModel<ThemeTokenRow>>,
    /// The scheme and each token row's override and placeholder as last
    /// drawn, so a row being typed in keeps its text otherwise.
    drawn: RefCell<Option<(Scheme, Vec<Drawn>)>>,
}

/// A token row's override and placeholder.
type Drawn = (String, String);

impl Editor {
    fn saved(&self) -> Map<String, Value> {
        self.store
            .me()
            .map(|me| me.account.preferences)
            .unwrap_or_default()
    }

    fn scheme(&self, saved: &Map<String, Value>) -> Scheme {
        let dark = self
            .window
            .upgrade()
            .is_some_and(|w| w.get_system_dark());
        crate::preferences(saved).active_scheme(dark)
    }

    pub(super) fn redraw(&self) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let saved = self.saved();
        let scheme = self.scheme(&saved);
        let g = window.global::<ThemeState>();

        let families = look::families();
        g.set_families(ModelRc::new(VecModel::from(
            families
                .iter()
                .map(|f| option(&f.name, if f.style { "Style" } else { "Colours" }))
                .collect::<Vec<_>>(),
        )));
        let current = look::matching_preset(&saved);
        let family = current.and_then(|p| families.iter().position(|f| f.name == p.family));
        g.set_family(family.map_or(-1, |i| i as i32));
        let variants: Vec<OptionItem> = family
            .map(|i| families[i].presets.iter().map(|p| option(&p.variant, "")).collect())
            .unwrap_or_default();
        let variant = family
            .zip(current)
            .and_then(|(i, c)| families[i].presets.iter().position(|p| p.id == c.id));
        g.set_variants(ModelRc::new(VecModel::from(variants)));
        g.set_variant(variant.map_or(-1, |i| i as i32));

        g.set_scheme_hint(
            format!(
                "Editing the {} scheme. A blank field keeps the theme's own value.",
                look::scheme_name(scheme)
            )
            .into(),
        );
        self.draw_tokens(&saved, scheme);

        let carry = look::carry_css(custom_css(&saved));
        let changes = look::carried_prefs(&saved, &carry, true);
        g.set_carry(!changes.is_empty());
        if !changes.is_empty() {
            let mut names: Vec<String> = carry
                .tokens
                .light
                .keys()
                .chain(carry.tokens.dark.keys())
                .map(|k| format!("--{k}"))
                .collect();
            names.sort();
            names.dedup();
            if let Some(font) = carry.font {
                names.push(format!("the {font} font"));
            }
            g.set_carry_hint(
                format!(
                    "This app does not run custom CSS. It sets {} that can be theme settings.",
                    names.join(", ")
                )
                .into(),
            );
        }
        g.set_skipped(ModelRc::new(VecModel::from(
            carry
                .skipped
                .iter()
                .map(|s| CssRuleRow {
                    text: s.text.as_str().into(),
                    reason: s.reason.as_str().into(),
                })
                .collect::<Vec<_>>(),
        )));

        g.set_saved(ModelRc::new(VecModel::from(
            look::saved_themes(&saved)
                .iter()
                .map(|(name, snap)| SavedThemeRow {
                    name: name.as_str().into(),
                    description: snap.describe().into(),
                })
                .collect::<Vec<_>>(),
        )));
    }

    fn draw_tokens(&self, saved: &Map<String, Value>, scheme: Scheme) {
        let own = look::clean_scheme_tokens(saved.get("theme_tokens"));
        let own = own.of(scheme);
        let file = look::theme_file(saved, scheme);
        let dark = scheme == Scheme::Dark;
        let resolved = theme::resolve(&file, &crate::preferences(saved), dark);
        let p = &resolved.main.palette;
        let radius = file.global.radius.map_or(6.0, |r| r.0);
        let shown = |key: &str| match key {
            "bg" => Some(p.bg),
            "surface" => Some(p.surface),
            "surface-2" => Some(p.surface_2),
            "line" => Some(p.line),
            "ink" => Some(p.ink),
            "ink-2" => Some(p.ink_2),
            "accent" => Some(p.accent),
            "accent-ink" => Some(p.accent_ink),
            _ => None,
        };
        let rows: Vec<(String, String)> = TOKENS
            .iter()
            .map(|t| {
                let placeholder = shown(t.key).map_or(format!("{radius}px"), look::hex);
                (own.get(t.key).cloned().unwrap_or_default(), placeholder)
            })
            .collect();
        let mut drawn = self.drawn.borrow_mut();
        let earlier = drawn.as_ref().filter(|(s, _)| *s == scheme).map(|d| &d.1);
        for (i, (t, (text, placeholder))) in TOKENS.iter().zip(&rows).enumerate() {
            if earlier.and_then(|e| e.get(i)) == Some(&(text.clone(), placeholder.clone())) {
                continue;
            }
            let row = ThemeTokenRow {
                label: t.label.into(),
                text: text.as_str().into(),
                placeholder: placeholder.as_str().into(),
                swatch: shown(t.key).unwrap_or_default(),
                set: !text.is_empty(),
                error: SharedString::new(),
            };
            if i < self.tokens.row_count() {
                self.tokens.set_row_data(i, row);
            } else {
                self.tokens.push(row);
            }
        }
        *drawn = Some((scheme, rows));
    }

    fn save(&self, preferences: Map<String, Value>) {
        self.store.write(Write::Preferences { preferences });
        (self.changed)();
        let store = self.store.clone();
        let changed = self.changed.clone();
        spawn(async move {
            store.flush().await;
            changed();
        });
    }

    fn family_chosen(&self, index: i32) {
        let saved = self.saved();
        let Some(family) = usize::try_from(index)
            .ok()
            .and_then(|i| look::families().get(i))
        else {
            return;
        };
        if look::matching_preset(&saved).is_some_and(|p| p.family == family.name) {
            return;
        }
        let preset = look::family_variant(family, self.scheme(&saved));
        self.save(look::preset_prefs(preset));
    }

    fn variant_chosen(&self, index: i32) {
        let saved = self.saved();
        let Some(current) = look::matching_preset(&saved) else {
            return;
        };
        let family = look::families().iter().find(|f| f.name == current.family);
        let Some(preset) = family.and_then(|f| f.presets.get(usize::try_from(index).ok()?)) else {
            return;
        };
        if preset.id != current.id {
            self.save(look::preset_prefs(preset));
        }
    }

    /// Saves row `index`'s text as the override for the scheme on screen;
    /// a blank field removes it. Text that is no change sends nothing.
    fn token_edited(&self, index: i32, reset: bool) {
        let Some((i, spec)) = usize::try_from(index)
            .ok()
            .and_then(|i| Some((i, TOKENS.get(i)?)))
        else {
            return;
        };
        let Some(mut row) = self.tokens.row_data(i) else {
            return;
        };
        let saved = self.saved();
        let scheme = self.scheme(&saved);
        let mut tokens = look::clean_scheme_tokens(saved.get("theme_tokens"));
        let typed = if reset { "" } else { row.text.trim() };
        let value = if typed.is_empty() {
            None
        } else {
            match look::writable(spec.key, typed) {
                Ok(value) => Some(value),
                Err(problem) => {
                    row.error = problem.into();
                    self.tokens.set_row_data(i, row);
                    return;
                }
            }
        };
        let own = tokens.of_mut(scheme);
        if own.get(spec.key) == value.as_ref() {
            if !row.error.is_empty() || reset {
                row.error = SharedString::new();
                row.text = value.unwrap_or_default().into();
                self.tokens.set_row_data(i, row);
            }
            return;
        }
        match value {
            Some(value) => own.insert(spec.key.into(), value),
            None => own.remove(spec.key),
        };
        row.error = SharedString::new();
        self.tokens.set_row_data(i, row);
        self.save(Map::from_iter([("theme_tokens".into(), tokens.to_value())]));
    }

    fn carry_over(&self) {
        let saved = self.saved();
        let changes = look::carried_prefs(&saved, &look::carry_css(custom_css(&saved)), true);
        if !changes.is_empty() {
            self.save(changes);
        }
    }

    fn save_current(&self) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<ThemeState>();
        let name: String = g.get_name().trim().chars().take(look::NAME_LENGTH).collect();
        if name.is_empty() {
            return;
        }
        let saved = self.saved();
        let mut themes = look::saved_themes(&saved);
        themes.insert(name, Snapshot::of(&saved));
        g.set_name(SharedString::new());
        self.save(Map::from_iter([("themes".into(), look::themes_value(&themes))]));
    }

    fn nth(&self, index: i32) -> Option<(String, Snapshot)> {
        look::saved_themes(&self.saved())
            .into_iter()
            .nth(usize::try_from(index).ok()?)
    }

    fn apply(&self, index: i32) {
        if let Some((_, snap)) = self.nth(index) {
            self.save(snap.prefs());
        }
    }

    fn show_file(&self, exporting: bool, title: String, hint: String, text: String) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<ThemeState>();
        g.set_exporting(exporting);
        g.set_file_title(title.into());
        g.set_file_hint(hint.into());
        g.set_file_text(text.into());
        g.set_file_error(SharedString::new());
        g.set_file_opens(g.get_file_opens().wrapping_add(1));
    }

    fn export(&self, name: &str, snap: &Snapshot) {
        let file = look::file_name(name);
        self.show_file(
            true,
            format!("Export {name}"),
            format!("Copy this text into a file named {file}."),
            look::export(name, snap),
        );
    }

    fn export_current(&self) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let typed = window.global::<ThemeState>().get_name();
        let name = match typed.trim() {
            "" => "Theme",
            name => name,
        };
        self.export(name, &Snapshot::of(&self.saved()));
    }

    fn import(&self) {
        self.show_file(
            false,
            "Import a theme".into(),
            "Paste the text of a theme file exported from Aquamarine.".into(),
            String::new(),
        );
    }

    /// Applies the pasted theme and adds it to the saved themes, asking
    /// first when it brings custom CSS.
    async fn import_text(&self) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<ThemeState>();
        let saved = self.saved();
        let imported = match look::import(&g.get_file_text(), &saved) {
            Ok(imported) => imported,
            Err(problem) => {
                g.set_file_error(problem.into());
                return;
            }
        };
        g.set_file_closes(g.get_file_closes().wrapping_add(1));
        let name = imported.name;
        if !imported.snapshot.css.trim().is_empty() {
            let ask = Ask {
                title: format!("Import \"{name}\" with its custom CSS?"),
                body: "Custom CSS can restyle or hide any part of the app, and load images or fonts from the web.".into(),
                action: "Import".into(),
                danger: false,
            };
            if !confirm(&window, ask).await {
                return;
            }
        }
        let mut prefs = imported.snapshot.prefs();
        let mut themes = look::saved_themes(&self.saved());
        themes.insert(name.clone(), imported.snapshot);
        prefs.insert("themes".into(), look::themes_value(&themes));
        self.save(prefs);
        let message = if imported.dropped {
            format!("Imported {name} without its region and component styles")
        } else {
            format!("Imported {name}")
        };
        note(&window, &message, ToastKind::Info);
    }

    async fn delete(&self, index: i32) {
        let Some((name, _)) = self.nth(index) else {
            return;
        };
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let ask = Ask {
            title: format!("Delete the theme \"{name}\"?"),
            body: String::new(),
            action: "Delete".into(),
            danger: true,
        };
        if !confirm(&window, ask).await {
            return;
        }
        let mut themes = look::saved_themes(&self.saved());
        if themes.remove(&name).is_some() {
            self.save(Map::from_iter([("themes".into(), look::themes_value(&themes))]));
        }
    }
}

fn custom_css(saved: &Map<String, Value>) -> &str {
    saved
        .get("custom_css")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn option(label: &str, detail: &str) -> OptionItem {
    OptionItem {
        label: label.into(),
        detail: detail.into(),
        icon: aquamarine_kit::IconName::None,
        disabled: false,
    }
}

fn bind(editor: &Rc<Editor>, g: &ThemeState) {
    let weak = Rc::downgrade(editor);
    let on = move |f: fn(&Editor)| {
        let weak = weak.clone();
        move || {
            if let Some(e) = weak.upgrade() {
                f(&e);
            }
        }
    };
    g.on_carry_over(on(Editor::carry_over));
    g.on_save_current(on(Editor::save_current));
    g.on_export_current(on(Editor::export_current));
    g.on_import(on(Editor::import));

    let weak = Rc::downgrade(editor);
    let at = move |f: fn(&Editor, i32)| {
        let weak = weak.clone();
        move |i| {
            if let Some(e) = weak.upgrade() {
                f(&e, i);
            }
        }
    };
    g.on_family_chosen(at(Editor::family_chosen));
    g.on_variant_chosen(at(Editor::variant_chosen));
    g.on_token_edited(at(|e, i| e.token_edited(i, false)));
    g.on_token_reset(at(|e, i| e.token_edited(i, true)));
    g.on_apply(at(Editor::apply));
    g.on_export(at(|e, i| {
        if let Some((name, snap)) = e.nth(i) {
            e.export(&name, &snap);
        }
    }));

    let weak = Rc::downgrade(editor);
    g.on_import_text(move || {
        if let Some(e) = weak.upgrade() {
            spawn(async move { e.import_text().await });
        }
    });
    let weak = Rc::downgrade(editor);
    g.on_delete(move |i| {
        if let Some(e) = weak.upgrade() {
            spawn(async move { e.delete(i).await });
        }
    });
}
