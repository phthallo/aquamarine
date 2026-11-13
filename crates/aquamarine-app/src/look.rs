//! The look preferences the Theme tab edits and the theme they make
//! (docs/behaviour/settings/theme.md). They are shared with the web client
//! (`clients/app/src/theme.ts`): `theme`, `accent`, `font`, `density` and
//! `panels`; `theme_tokens`, colour and radius overrides per scheme;
//! `theme_style`, the stock theme whose regions and components apply; and
//! `themes`, saved snapshots of all of them with `custom_css`. Theme files
//! of version 1 are the web client's snapshots; version 2 files are the
//! kit's schema.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use aquamarine_core::custom_css;
use aquamarine_kit::theme::color::{ColorExpr, Rgba};
use aquamarine_kit::theme::schema::{ColorTokens, Px, SchemeChoice};
use aquamarine_kit::theme::{self, Scheme, ThemeFile};
use serde::Serialize;
use serde_json::{Map, Value, json};

pub(crate) struct TokenSpec {
    pub key: &'static str,
    pub label: &'static str,
    /// A colour; otherwise a length.
    pub color: bool,
}

/// The overrides the editor shows, in the web client's order.
pub(crate) const TOKENS: [TokenSpec; 9] = [
    TokenSpec {
        key: "bg",
        label: "Background",
        color: true,
    },
    TokenSpec {
        key: "surface",
        label: "Surface",
        color: true,
    },
    TokenSpec {
        key: "surface-2",
        label: "Raised surface",
        color: true,
    },
    TokenSpec {
        key: "line",
        label: "Border",
        color: true,
    },
    TokenSpec {
        key: "ink",
        label: "Text",
        color: true,
    },
    TokenSpec {
        key: "ink-2",
        label: "Muted text",
        color: true,
    },
    TokenSpec {
        key: "accent",
        label: "Accent",
        color: true,
    },
    TokenSpec {
        key: "accent-ink",
        label: "Text on accent",
        color: true,
    },
    TokenSpec {
        key: "radius",
        label: "Corner radius",
        color: false,
    },
];

const LOOK_KEYS: [(&str, &str); 5] = [
    ("theme", "system"),
    ("accent", "blue"),
    ("font", "sans"),
    ("density", "comfortable"),
    ("panels", "flush"),
];

/// The longest saved theme name and custom CSS a snapshot keeps.
pub(crate) const NAME_LENGTH: usize = 60;
const CSS_LENGTH: usize = 20_000;

pub(crate) const FORMAT: &str = "aquamarine-theme";

pub(crate) type Tokens = BTreeMap<String, String>;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub(crate) struct SchemeTokens {
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub light: Tokens,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub dark: Tokens,
}

impl SchemeTokens {
    pub fn of(&self, scheme: Scheme) -> &Tokens {
        match scheme {
            Scheme::Light => &self.light,
            Scheme::Dark => &self.dark,
        }
    }

    pub fn of_mut(&mut self, scheme: Scheme) -> &mut Tokens {
        match scheme {
            Scheme::Light => &mut self.light,
            Scheme::Dark => &mut self.dark,
        }
    }

    pub fn count(&self) -> usize {
        self.light.len() + self.dark.len()
    }

    pub fn to_value(&self) -> Value {
        serde_json::to_value(self).unwrap_or_default()
    }
}

pub(crate) fn scheme_name(scheme: Scheme) -> &'static str {
    match scheme {
        Scheme::Light => "light",
        Scheme::Dark => "dark",
    }
}

/// Whether the web client keeps `value` for `key` when it reads the
/// preferences; it drops anything else.
fn readable(key: &str, value: &str) -> bool {
    match TOKENS.iter().find(|t| t.key == key) {
        Some(t) if t.color => css_color(value),
        Some(_) => css_length(value).is_some(),
        None => false,
    }
}

fn css_color(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    if ["url", "image", "\\", "\"", "'"]
        .iter()
        .any(|s| lower.contains(s))
    {
        return false;
    }
    if let Some(hex) = lower.strip_prefix('#') {
        return (3..=8).contains(&hex.len()) && hex.chars().all(|c| c.is_ascii_hexdigit());
    }
    if lower.chars().all(|c| c.is_ascii_lowercase()) {
        return !lower.is_empty();
    }
    let functions = [
        "rgb",
        "rgba",
        "hsl",
        "hsla",
        "oklch",
        "oklab",
        "lab",
        "lch",
        "color",
        "color-mix",
    ];
    lower.split_once('(').is_some_and(|(name, rest)| {
        functions.contains(&name)
            && rest.ends_with(')')
            && !rest[..rest.len() - 1].contains([';', '{', '}', ')'])
    })
}

/// A `px`, `rem` or `em` length in px, taking a rem as 16 px.
fn css_length(value: &str) -> Option<f32> {
    let (number, scale) = if let Some(n) = value.strip_suffix("px") {
        (n, 1.0)
    } else if let Some(n) = value
        .strip_suffix("rem")
        .or_else(|| value.strip_suffix("em"))
    {
        (n, 16.0)
    } else {
        return None;
    };
    let (whole, fraction) = number.split_once('.').unwrap_or((number, "0"));
    let digits = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit());
    if !digits(whole) || !digits(fraction) {
        return None;
    }
    number.parse::<f32>().ok().map(|n| n * scale)
}

/// A colour both clients draw: hex, `rgb()`, `rgba()` or `transparent`.
fn literal(value: &str) -> Option<ColorExpr> {
    match ColorExpr::parse(value) {
        Ok(expr @ ColorExpr::Literal(_)) if css_color(value) => Some(expr),
        _ => None,
    }
}

/// The value to save for `key` from what was typed, or why it is refused.
/// A bare number is a radius in px.
pub(crate) fn writable(key: &str, typed: &str) -> Result<String, &'static str> {
    let text = typed.trim();
    let color = TOKENS
        .iter()
        .find(|t| t.key == key)
        .is_some_and(|t| t.color);
    if color {
        literal(text)
            .map(|_| text.to_string())
            .ok_or("Use a hex colour such as #1f6feb, or rgb()")
    } else {
        let text = if !text.is_empty() && text.chars().all(|c| c.is_ascii_digit() || c == '.') {
            format!("{text}px")
        } else {
            text.to_string()
        };
        match css_length(&text) {
            Some(px) if px <= 1000.0 => Ok(text),
            _ => Err("Use a length such as 8px"),
        }
    }
}

fn clean_tokens(raw: Option<&Value>) -> Tokens {
    let Some(raw) = raw.and_then(Value::as_object) else {
        return Tokens::new();
    };
    raw.iter()
        .filter_map(|(key, value)| {
            let text = match value {
                Value::String(s) => s.trim().to_string(),
                Value::Number(n) => n.to_string(),
                _ => return None,
            };
            readable(key, &text).then(|| (key.clone(), text))
        })
        .collect()
}

pub(crate) fn clean_scheme_tokens(raw: Option<&Value>) -> SchemeTokens {
    SchemeTokens {
        light: clean_tokens(raw.and_then(|r| r.get("light"))),
        dark: clean_tokens(raw.and_then(|r| r.get("dark"))),
    }
}

fn string(saved: &Map<String, Value>, key: &str) -> String {
    saved
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

// Presets ----------------------------------------------------------------------

pub(crate) struct Preset {
    pub id: String,
    pub family: String,
    /// The label among the family's presets.
    pub variant: String,
    pub scheme: SchemeChoice,
    /// Restyles regions or components, beyond the colours.
    pub style: bool,
    pub tokens: Tokens,
}

pub(crate) struct Family {
    pub name: String,
    pub style: bool,
    /// The family's presets: system first, then light, then dark.
    pub presets: Vec<&'static Preset>,
}

/// The stock themes as presets.
pub(crate) fn presets() -> &'static [Preset] {
    static PRESETS: OnceLock<Vec<Preset>> = OnceLock::new();
    PRESETS.get_or_init(|| {
        theme::preset_ids()
            .filter_map(|id| theme::preset(id)?.ok())
            .map(|file| preset_of(&file))
            .collect()
    })
}

fn preset_of(file: &ThemeFile) -> Preset {
    let mut tokens = Tokens::new();
    let colors = match file.scheme {
        SchemeChoice::Light => file.colors.light.as_ref(),
        SchemeChoice::Dark => file.colors.dark.as_ref(),
        SchemeChoice::System => None,
    };
    if let Some(colors) = colors {
        for (key, value) in color_fields(colors) {
            if let Some(value) = value {
                tokens.insert(key.to_string(), value.to_string());
            }
        }
        if let Some(radius) = file.global.radius {
            tokens.insert("radius".into(), format!("{}px", radius.0));
        }
    }
    let name = file.name.as_str();
    Preset {
        id: file.id.as_str().to_string(),
        family: file.family.as_ref().map_or(name, |f| f.as_str()).into(),
        variant: file.variant.as_ref().map_or(name, |v| v.as_str()).into(),
        scheme: file.scheme,
        style: file.regions != Default::default() || file.components != Default::default(),
        tokens,
    }
}

fn color_fields(c: &ColorTokens) -> [(&'static str, Option<&ColorExpr>); 8] {
    [
        ("bg", c.bg.as_ref()),
        ("surface", c.surface.as_ref()),
        ("surface-2", c.surface_2.as_ref()),
        ("line", c.line.as_ref()),
        ("ink", c.ink.as_ref()),
        ("ink-2", c.ink_2.as_ref()),
        ("accent", c.accent.as_ref()),
        ("accent-ink", c.accent_ink.as_ref()),
    ]
}

fn color_field<'a>(c: &'a mut ColorTokens, key: &str) -> Option<&'a mut Option<ColorExpr>> {
    Some(match key {
        "bg" => &mut c.bg,
        "surface" => &mut c.surface,
        "surface-2" => &mut c.surface_2,
        "line" => &mut c.line,
        "ink" => &mut c.ink,
        "ink-2" => &mut c.ink_2,
        "accent" => &mut c.accent,
        "accent-ink" => &mut c.accent_ink,
        _ => return None,
    })
}

/// Presets grouped by family, the Default family first, then by name.
pub(crate) fn families() -> &'static [Family] {
    static FAMILIES: OnceLock<Vec<Family>> = OnceLock::new();
    FAMILIES.get_or_init(|| {
        let mut out: Vec<Family> = Vec::new();
        for p in presets() {
            match out.iter_mut().find(|f| f.name == p.family) {
                Some(f) => f.presets.push(p),
                None => out.push(Family {
                    name: p.family.clone(),
                    style: false,
                    presets: vec![p],
                }),
            }
        }
        let order = |s: SchemeChoice| match s {
            SchemeChoice::System => 0,
            SchemeChoice::Light => 1,
            SchemeChoice::Dark => 2,
        };
        for f in &mut out {
            f.presets.sort_by_key(|p| order(p.scheme));
            f.style = f.presets.iter().any(|p| p.style);
        }
        out.sort_by_key(|f| (f.name != "Default", f.name.to_lowercase()));
        out
    })
}

/// The preset to apply when `family` is picked: the first that keeps the
/// scheme on screen.
pub(crate) fn family_variant(family: &Family, scheme: Scheme) -> &'static Preset {
    let keeps = |p: &&&Preset| match p.scheme {
        SchemeChoice::System => true,
        SchemeChoice::Light => scheme == Scheme::Light,
        SchemeChoice::Dark => scheme == Scheme::Dark,
    };
    family
        .presets
        .iter()
        .find(keeps)
        .unwrap_or(&family.presets[0])
}

fn choice_name(choice: SchemeChoice) -> &'static str {
    match choice {
        SchemeChoice::Light => "light",
        SchemeChoice::Dark => "dark",
        SchemeChoice::System => "system",
    }
}

/// The preferences that apply `preset`: its scheme and colours, its style,
/// and the accent back to blue. Font, density, panels and custom CSS stay.
pub(crate) fn preset_prefs(preset: &Preset) -> Map<String, Value> {
    let mut tokens = SchemeTokens::default();
    match preset.scheme {
        SchemeChoice::Light => tokens.light = preset.tokens.clone(),
        SchemeChoice::Dark => tokens.dark = preset.tokens.clone(),
        SchemeChoice::System => {}
    }
    let style = if preset.style { preset.id.as_str() } else { "" };
    Map::from_iter([
        ("theme".to_string(), json!(choice_name(preset.scheme))),
        ("accent".to_string(), json!("blue")),
        ("theme_tokens".to_string(), tokens.to_value()),
        ("theme_style".to_string(), json!(style)),
    ])
}

/// The preset the preferences match exactly, if any.
pub(crate) fn matching_preset(saved: &Map<String, Value>) -> Option<&'static Preset> {
    let tokens = clean_scheme_tokens(saved.get("theme_tokens"));
    let theme = saved
        .get("theme")
        .and_then(Value::as_str)
        .unwrap_or("system");
    presets().iter().find(|p| {
        choice_name(p.scheme) == theme
            && preset_prefs(p).get("theme_tokens") == Some(&tokens.to_value())
    })
}

/// The stock theme `theme_style` names, if it is a style.
fn style_preset(saved: &Map<String, Value>) -> Option<&'static Preset> {
    let style = string(saved, "theme_style");
    presets().iter().find(|p| p.style && p.id == style)
}

/// The theme the preferences make in `scheme`: the style's stock theme or
/// the default one, with the overrides laid over its colours. A radius
/// override counts in its own scheme only. Values the kit cannot draw keep
/// the theme's own.
pub(crate) fn theme_file(saved: &Map<String, Value>, scheme: Scheme) -> ThemeFile {
    let mut file = style_preset(saved)
        .and_then(|p| theme::preset(&p.id)?.ok())
        .unwrap_or_else(theme::default_theme);
    let tokens = clean_scheme_tokens(saved.get("theme_tokens"));
    for s in [Scheme::Light, Scheme::Dark] {
        let own = tokens.of(s);
        if own.is_empty() {
            continue;
        }
        let colors = match s {
            Scheme::Light => file.colors.light.get_or_insert_with(Default::default),
            Scheme::Dark => file.colors.dark.get_or_insert_with(Default::default),
        };
        for (key, value) in own {
            if let (Some(field), Some(expr)) = (color_field(colors, key), literal(value)) {
                *field = Some(expr);
            }
        }
        if s == scheme
            && let Some(px) = own.get("radius").and_then(|r| css_length(r))
            && let Ok(px) = Px::try_from(px)
        {
            file.global.radius = Some(px);
        }
    }
    file
}

/// `#rrggbb` for a colour the kit resolved.
pub(crate) fn hex(color: slint::Color) -> String {
    let rgba = Rgba {
        r: f32::from(color.red()) / 255.0,
        g: f32::from(color.green()) / 255.0,
        b: f32::from(color.blue()) / 255.0,
        a: f32::from(color.alpha()) / 255.0,
    };
    rgba.to_string()
}

// Snapshots and theme files ------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Look {
    pub theme: String,
    pub accent: String,
    pub font: String,
    pub density: String,
    pub panels: String,
}

/// A saved theme: the look, the overrides, the custom CSS and the style.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Snapshot {
    pub look: Look,
    pub tokens: SchemeTokens,
    pub css: String,
    pub style: String,
}

fn look_of(source: Option<&Value>) -> Look {
    let read = |key: &str| {
        let default = LOOK_KEYS
            .iter()
            .find(|(k, _)| *k == key)
            .map_or("", |d| d.1);
        source
            .and_then(|s| s.get(key))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(default)
            .to_string()
    };
    Look {
        theme: read("theme"),
        accent: read("accent"),
        font: read("font"),
        density: read("density"),
        panels: read("panels"),
    }
}

fn clean_style(style: &str) -> String {
    if presets().iter().any(|p| p.style && p.id == style) {
        style.to_string()
    } else {
        String::new()
    }
}

impl Snapshot {
    /// The live look.
    pub fn of(saved: &Map<String, Value>) -> Snapshot {
        Snapshot {
            look: look_of(Some(&Value::Object(saved.clone()))),
            tokens: clean_scheme_tokens(saved.get("theme_tokens")),
            css: string(saved, "custom_css"),
            style: clean_style(&string(saved, "theme_style")),
        }
    }

    fn read(value: &Value) -> Option<Snapshot> {
        let v = value.as_object()?;
        let css = v.get("css").and_then(Value::as_str).unwrap_or_default();
        Some(Snapshot {
            look: look_of(v.get("look")),
            tokens: clean_scheme_tokens(v.get("tokens")),
            css: css.chars().take(CSS_LENGTH).collect(),
            style: clean_style(v.get("style").and_then(Value::as_str).unwrap_or_default()),
        })
    }

    /// The preferences that put the snapshot in place. Custom CSS is only
    /// replaced by a snapshot that has some.
    pub fn prefs(&self) -> Map<String, Value> {
        let mut out = Map::new();
        for (key, value) in [
            ("theme", &self.look.theme),
            ("accent", &self.look.accent),
            ("font", &self.look.font),
            ("density", &self.look.density),
            ("panels", &self.look.panels),
        ] {
            out.insert(key.into(), json!(value));
        }
        out.insert("theme_tokens".into(), self.tokens.to_value());
        out.insert("theme_style".into(), json!(self.style));
        if !self.css.trim().is_empty() {
            out.insert("custom_css".into(), json!(self.css));
        }
        out
    }

    /// "dark · blue · sans · 2 overrides · custom CSS".
    pub fn describe(&self) -> String {
        let mut parts = vec![
            self.look.theme.clone(),
            self.look.accent.clone(),
            self.look.font.clone(),
        ];
        match self.tokens.count() {
            0 => {}
            1 => parts.push("1 override".into()),
            n => parts.push(format!("{n} overrides")),
        }
        if !self.style.is_empty() {
            parts.push(format!("{} style", self.style));
        }
        if !self.css.trim().is_empty() {
            parts.push("custom CSS".into());
        }
        parts.join(" · ")
    }

    fn to_value(&self) -> Value {
        serde_json::to_value(self).unwrap_or_default()
    }
}

/// The saved themes by name.
pub(crate) fn saved_themes(saved: &Map<String, Value>) -> BTreeMap<String, Snapshot> {
    let Some(raw) = saved.get("themes").and_then(Value::as_object) else {
        return BTreeMap::new();
    };
    raw.iter()
        .filter_map(|(name, value)| {
            let name: String = name.trim().chars().take(NAME_LENGTH).collect();
            Some((name, Snapshot::read(value)?)).filter(|(n, _)| !n.is_empty())
        })
        .collect()
}

pub(crate) fn themes_value(themes: &BTreeMap<String, Snapshot>) -> Value {
    Value::Object(
        themes
            .iter()
            .map(|(name, snap)| (name.clone(), snap.to_value()))
            .collect(),
    )
}

/// `<name>.theme.json`, with characters file systems refuse replaced.
pub(crate) fn file_name(name: &str) -> String {
    let safe: String = name
        .chars()
        .map(|c| if "\\/:*?\"<>|".contains(c) { '-' } else { c })
        .collect();
    format!("{safe}.theme.json")
}

/// The theme file the web client writes for `snap`.
pub(crate) fn export(name: &str, snap: &Snapshot) -> String {
    #[derive(Serialize)]
    struct File<'a> {
        format: &'static str,
        version: u32,
        name: &'a str,
        #[serde(flatten)]
        snap: &'a Snapshot,
    }
    let file = File {
        format: FORMAT,
        version: 1,
        name,
        snap,
    };
    serde_json::to_string_pretty(&file).unwrap_or_default() + "\n"
}

pub(crate) struct Imported {
    pub name: String,
    pub snapshot: Snapshot,
    /// What a version 2 file had that preferences cannot hold.
    pub dropped: bool,
}

/// Reads a theme file. A version 2 file keeps the look of `saved` but its
/// scheme, its colours and radius as overrides, and its style when it is a
/// stock one.
pub(crate) fn import(text: &str, saved: &Map<String, Value>) -> Result<Imported, String> {
    let value: Value =
        serde_json::from_str(text).map_err(|_| "That text is not JSON".to_string())?;
    if value.get("format").and_then(Value::as_str) != Some(FORMAT) {
        return Err("That text is not an Aquamarine theme".into());
    }
    let named = |default: &str| {
        let name = value.get("name").and_then(Value::as_str).unwrap_or(default);
        let name: String = name.trim().chars().take(NAME_LENGTH).collect();
        if name.is_empty() {
            "Imported".to_string()
        } else {
            name
        }
    };
    if value.get("version").and_then(Value::as_u64) == Some(1) {
        let snapshot = Snapshot::read(&value).ok_or("That theme file has no look in it")?;
        return Ok(Imported {
            name: named("Imported"),
            snapshot,
            dropped: false,
        });
    }
    let file = theme::parse(text).map_err(|e| e.to_string())?;
    let stock = presets().iter().find(|p| p.id == file.id.as_str());
    let own = preset_of(&file);
    let mut tokens = SchemeTokens::default();
    let schemes: &[Scheme] = match file.scheme {
        SchemeChoice::Light => &[Scheme::Light],
        SchemeChoice::Dark => &[Scheme::Dark],
        SchemeChoice::System => &[],
    };
    for &s in schemes {
        *tokens.of_mut(s) = own
            .tokens
            .iter()
            .filter(|(k, v)| writable(k, v).is_ok())
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
    }
    let style = stock.filter(|p| p.style).map_or("", |p| p.id.as_str());
    let mut look = Snapshot::of(saved).look;
    look.theme = choice_name(file.scheme).into();
    look.accent = "blue".into();
    Ok(Imported {
        name: named(file.name.as_str()),
        snapshot: Snapshot {
            look,
            tokens,
            css: String::new(),
            style: style.into(),
        },
        dropped: own.style && stock.is_none(),
    })
}

/// What custom CSS carries over to the theme preferences.
pub(crate) struct CssCarry {
    pub tokens: SchemeTokens,
    pub font: Option<&'static str>,
    pub skipped: Vec<custom_css::Skipped>,
}

/// The overrides and font `css` sets, with values this app cannot draw
/// moved to the skipped rules.
pub(crate) fn carry_css(css: &str) -> CssCarry {
    let mapped = custom_css::map(css);
    let mut tokens = SchemeTokens::default();
    let mut skipped = mapped.skipped;
    for o in mapped.overrides {
        match writable(&o.key, &o.value) {
            Ok(value) => {
                for (on, scheme) in [
                    (o.schemes.light, Scheme::Light),
                    (o.schemes.dark, Scheme::Dark),
                ] {
                    if on {
                        tokens.of_mut(scheme).insert(o.key.clone(), value.clone());
                    }
                }
            }
            Err(reason) => skipped.push(custom_css::Skipped {
                text: o.text,
                reason: reason.into(),
            }),
        }
    }
    CssCarry {
        tokens,
        font: mapped.font,
        skipped,
    }
}

/// The preferences that put `carry` in place over `saved`: its overrides
/// laid over the saved ones, and its font. Empty when nothing changes.
/// Custom CSS itself stays as it is.
/// Without `overwrite` only gaps are filled: a token the scheme has no
/// override for, and the font while it is unset.
pub(crate) fn carried_prefs(
    saved: &Map<String, Value>,
    carry: &CssCarry,
    overwrite: bool,
) -> Map<String, Value> {
    let mut out = Map::new();
    let before = clean_scheme_tokens(saved.get("theme_tokens"));
    let mut tokens = before.clone();
    for scheme in [Scheme::Light, Scheme::Dark] {
        let own = tokens.of_mut(scheme);
        for (key, value) in carry.tokens.of(scheme) {
            if overwrite || !own.contains_key(key) {
                own.insert(key.clone(), value.clone());
            }
        }
    }
    if tokens != before {
        out.insert("theme_tokens".into(), tokens.to_value());
    }
    let current = string(saved, "font");
    let open = overwrite || current.is_empty();
    let current = if current.is_empty() { "sans" } else { &current };
    if let Some(font) = carry.font
        && open
        && current != font
    {
        out.insert("font".into(), json!(font));
    }
    out
}
