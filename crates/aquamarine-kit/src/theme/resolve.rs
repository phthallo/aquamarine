//! Turns a theme file and the look preferences into the values the `Theme`
//! global holds.

use super::color::{ColorExpr, Palette, Rgba, Token};
use super::schema::{
    Background, ButtonTokens, ButtonVariantTokens, Case, ChipStyle, ColorTokens, Corners, Divider,
    FontRole, Hover, NavBar, Pressed, Radius, RegionTokens, SchemeChoice, Separator, Shadow,
    TabSelectedStyle, ThemeFile,
};
use crate::{
    ButtonLook, ButtonSet, CardLook, CheckLook, ChipLook, DividerStyle, FieldLook, Fill,
    HeadingLook, IconButtonLook, Motion, NavBarStyle, NavItemLook, OverlayLook, ProseLook,
    RegionLook, ShadowLook, SidebarHeadingLook, TabLook, TabStyle, TaskRowLook, Typeface,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SchemePreference {
    #[default]
    System,
    Light,
    Dark,
}

/// The accent preference. A theme that sets its own `accent` colour wins
/// over it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Accent {
    #[default]
    Blue,
    Teal,
    Green,
    Amber,
    Rose,
    Violet,
    Gray,
}

impl Accent {
    /// The accent and its light-scheme `accent-soft`.
    fn colors(self) -> (Rgba, Rgba) {
        let (accent, soft) = match self {
            Accent::Blue => (0x2f5fd0, 0xe6ecfb),
            Accent::Teal => (0x0f7f82, 0xdff2f2),
            Accent::Green => (0x2b7a45, 0xe2f1e6),
            Accent::Amber => (0xa35f07, 0xf9ecd7),
            Accent::Rose => (0xbf3a5a, 0xfae4ea),
            Accent::Violet => (0x6243c9, 0xebe5fa),
            Accent::Gray => (0x4e4e49, 0xe7e7e4),
        };
        (Rgba::rgb(accent), Rgba::rgb(soft))
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Density {
    #[default]
    Comfortable,
    Compact,
}

/// Rounded panels are drawn by the app shell; regions' own backgrounds win
/// over the panel frame.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Panels {
    #[default]
    Flush,
    Rounded,
}

/// The look preferences a person sets, which apply on top of a theme.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Preferences {
    pub scheme: SchemePreference,
    pub accent: Accent,
    pub font: FontRole,
    pub density: Density,
    pub panels: Panels,
}

impl Default for Preferences {
    fn default() -> Self {
        Preferences {
            scheme: SchemePreference::System,
            accent: Accent::Blue,
            font: FontRole::Sans,
            density: Density::Comfortable,
            panels: Panels::Flush,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scheme {
    Light,
    Dark,
}

impl Preferences {
    /// The preferences after choosing `theme`: the scheme becomes the
    /// theme's and the accent goes back to blue, so it does not tint a theme
    /// that has no accent of its own. Font, density and panels stay.
    pub fn with_theme(self, theme: &ThemeFile) -> Preferences {
        let scheme = match theme.scheme {
            SchemeChoice::Light => SchemePreference::Light,
            SchemeChoice::Dark => SchemePreference::Dark,
            SchemeChoice::System => SchemePreference::System,
        };
        Preferences {
            scheme,
            accent: Accent::Blue,
            ..self
        }
    }

    pub fn active_scheme(self, system_dark: bool) -> Scheme {
        match self.scheme {
            SchemePreference::Light => Scheme::Light,
            SchemePreference::Dark => Scheme::Dark,
            SchemePreference::System if system_dark => Scheme::Dark,
            SchemePreference::System => Scheme::Light,
        }
    }
}

/// Everything the `Theme` global holds.
#[derive(Clone, Debug, PartialEq)]
pub struct ResolvedTheme {
    pub scheme: Scheme,
    pub main: RegionLook,
    pub sidebar: RegionLook,
    pub status_bar: RegionLook,
    pub tab_strip: RegionLook,
    /// Font stacks for body text and for headings. `apply` picks the first
    /// installed family of each.
    pub font: Vec<String>,
    pub heading_font: Vec<String>,
    pub mono_font: Vec<String>,
    /// The stacks prose and row meta pick with their `font` tokens.
    pub sans_font: Vec<String>,
    pub serif_font: Vec<String>,
    pub font_size: f32,
    pub space: f32,
    pub row: f32,
    pub motion: Motion,
}

impl ResolvedTheme {
    pub fn region(&self, region: crate::Region) -> &RegionLook {
        match region {
            crate::Region::Main => &self.main,
            crate::Region::Sidebar => &self.sidebar,
            crate::Region::StatusBar => &self.status_bar,
            crate::Region::TabStrip => &self.tab_strip,
        }
    }
}

const SANS: &[&str] = &[
    "ui-sans-serif",
    "system-ui",
    "-apple-system",
    "Segoe UI",
    "Roboto",
    "Helvetica Neue",
    "sans-serif",
];
const SERIF: &[&str] = &[
    "ui-serif",
    "Iowan Old Style",
    "Palatino Linotype",
    "Palatino",
    "Book Antiqua",
    "serif",
];
const MONO: &[&str] = &[
    "ui-monospace",
    "SF Mono",
    "Menlo",
    "Consolas",
    "Liberation Mono",
    "monospace",
];

/// Resolves `theme` with `prefs`. `system_dark` is whether the system asks
/// for the dark scheme, used when the scheme preference is `system`.
pub fn resolve(theme: &ThemeFile, prefs: &Preferences, system_dark: bool) -> ResolvedTheme {
    let scheme = prefs.active_scheme(system_dark);
    let global = global_palette(theme, prefs, scheme);
    let g = &theme.global;

    let stack = |role: FontRole| -> Vec<String> {
        let (own, stock) = match role {
            FontRole::Sans => (&g.font_sans, SANS),
            FontRole::Serif => (&g.font_serif, SERIF),
            FontRole::Mono => (&g.font_mono, MONO),
        };
        match own {
            Some(stack) => stack.families().map(String::from).collect(),
            None => stock.iter().map(|s| s.to_string()).collect(),
        }
    };
    let body = g.font.unwrap_or(prefs.font);
    let font = stack(body);
    let heading_font = g.heading_font.map_or_else(|| font.clone(), stack);

    let compact = prefs.density == Density::Compact;
    let space = g.space.map_or(8.0, |s| s.0) * if compact { 0.75 } else { 1.0 };
    let row = g.row.map_or(40.0, |r| r.0) * if compact { 0.8 } else { 1.0 };
    let radius = g.radius.map_or(6.0, |r| r.0);
    let ctx = Context {
        theme,
        square: g.corners == Some(Corners::Square),
        radius,
        radius_lg: g.radius_lg.map_or(radius + 4.0, |r| r.0),
        space,
        body,
        font_size: g.font_size.map_or(15.0, |s| s.0),
    };

    let motion = g.motion.clone().unwrap_or_default();
    let ms = |v: Option<super::schema::Millis>, default: u32| i64::from(v.map_or(default, |m| m.0));
    let r = &theme.regions;
    ResolvedTheme {
        scheme,
        main: ctx.region(&global, r.main.as_ref(), RegionKind::Main),
        sidebar: ctx.region(&global, r.sidebar.as_ref(), RegionKind::Edge),
        status_bar: ctx.region(&global, r.status_bar.as_ref(), RegionKind::Edge),
        tab_strip: ctx.region(&global, r.tab_strip.as_ref(), RegionKind::Edge),
        font,
        heading_font,
        mono_font: stack(FontRole::Mono),
        sans_font: stack(FontRole::Sans),
        serif_font: stack(FontRole::Serif),
        font_size: ctx.font_size,
        space,
        row,
        motion: Motion {
            short: ms(motion.short, 120),
            medium: ms(motion.medium, 150),
            long: ms(motion.long, 200),
        },
    }
}

fn stock(scheme: Scheme, token: Token) -> Rgba {
    use Token::*;
    let hex = match (scheme, token) {
        (Scheme::Light, Bg) => 0xffffff,
        (Scheme::Light, Surface) => 0xf4f4f2,
        (Scheme::Light, Surface2) => 0xe9e9e6,
        (Scheme::Light, Line) => 0xd9d9d5,
        (Scheme::Light, LineStrong) => 0x80807a,
        (Scheme::Light, Ink) => 0x1c1c1a,
        (Scheme::Light, Ink2) => 0x5c5c57,
        (Scheme::Light, Ink3) => 0x6f6f69,
        (Scheme::Light, Danger) => 0xb4232c,
        (Scheme::Light, DangerBg) => 0xfbe9ea,
        (Scheme::Light, Ok) => 0x1f7a4d,
        (Scheme::Light, OkBg) => 0xe4f3ea,
        (Scheme::Light, Warn) => 0x8a5a00,
        (Scheme::Light, WarnBg) => 0xfbf1dc,
        (Scheme::Dark, Bg) => 0x1b1a18,
        (Scheme::Dark, Surface) => 0x242320,
        (Scheme::Dark, Surface2) => 0x2e2d29,
        (Scheme::Dark, Line) => 0x3a3934,
        (Scheme::Dark, LineStrong) => 0x7a786f,
        (Scheme::Dark, Ink) => 0xecebe6,
        (Scheme::Dark, Ink2) => 0xb3b1a8,
        (Scheme::Dark, Ink3) => 0x94928a,
        (Scheme::Dark, Danger) => 0xf08a90,
        (Scheme::Dark, DangerBg) => 0x3a2325,
        (Scheme::Dark, Ok) => 0x7ccf9c,
        (Scheme::Dark, OkBg) => 0x1f3328,
        (Scheme::Dark, Warn) => 0xe8b85a,
        (Scheme::Dark, WarnBg) => 0x3a2f1a,
        // Accent, focus, link and selection come from the accent preference
        // and are filled in by `global_palette`.
        _ => 0xffffff,
    };
    Rgba::rgb(hex)
}

fn overrides(c: &ColorTokens) -> [(Token, &Option<ColorExpr>); 22] {
    use Token::*;
    [
        (Bg, &c.bg),
        (Surface, &c.surface),
        (Surface2, &c.surface_2),
        (Line, &c.line),
        (Ink, &c.ink),
        (Ink2, &c.ink_2),
        (Accent, &c.accent),
        (AccentInk, &c.accent_ink),
        (Danger, &c.danger),
        (DangerInk, &c.danger_ink),
        (DangerBg, &c.danger_bg),
        (Ok, &c.ok),
        (OkBg, &c.ok_bg),
        (Warn, &c.warn),
        (WarnBg, &c.warn_bg),
        (AccentSoft, &c.accent_soft),
        (Focus, &c.focus),
        (Link, &c.link),
        (LineStrong, &c.line_strong),
        (Ink3, &c.ink_3),
        (SelectionBg, &c.selection_bg),
        (SelectionInk, &c.selection_ink),
    ]
}

/// The stock palette, the accent preference, the theme's colours for the
/// scheme, then the tokens the design system derives from them, in the
/// precedence `theme.ts` and the shared stylesheet give them.
fn global_palette(theme: &ThemeFile, prefs: &Preferences, scheme: Scheme) -> Palette {
    let (accent, soft) = prefs.accent.colors();
    let mut p = Palette::from_fn(|t| stock(scheme, t));
    p.set(Token::Accent, accent);

    let own = match scheme {
        Scheme::Light => theme.colors.light.as_ref(),
        Scheme::Dark => theme.colors.dark.as_ref(),
    };
    let mut set = Vec::new();
    if let Some(own) = own {
        for (token, value) in overrides(own) {
            if let Some(expr) = value {
                let color = expr.resolve(&p);
                p.set(token, color);
                set.push(token);
            }
        }
    }
    let is_set = |t: Token| set.contains(&t);
    let own_accent = is_set(Token::Accent);
    let dark = scheme == Scheme::Dark;
    let white = Rgba::rgb(0xffffff);

    let (a, bg, ink) = (p.get(Token::Accent), p.get(Token::Bg), p.get(Token::Ink));
    let soft = if own_accent {
        a.mix(bg, 0.18)
    } else if dark {
        a.mix(bg, 0.22)
    } else {
        soft
    };
    let link = if own_accent || !dark {
        a
    } else {
        a.mix(white, 0.5)
    };
    let derived = [
        (Token::AccentSoft, Some(soft)),
        (Token::Link, Some(link)),
        (Token::Focus, Some(link)),
        (
            Token::LineStrong,
            is_set(Token::Line).then(|| p.get(Token::Line).mix(ink, 0.6)),
        ),
        (
            Token::Ink3,
            is_set(Token::Ink2).then(|| p.get(Token::Ink2).mix(bg, 0.9)),
        ),
        (Token::SelectionInk, Some(ink)),
    ];
    for (token, color) in derived {
        if let (false, Some(color)) = (is_set(token), color) {
            p.set(token, color);
        }
    }
    if !is_set(Token::SelectionBg) {
        p.set(Token::SelectionBg, p.get(Token::AccentSoft));
    }
    p
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RegionKind {
    Main,
    Edge,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Variant {
    Primary,
    Default,
    Danger,
    Quiet,
}

struct Context<'a> {
    theme: &'a ThemeFile,
    square: bool,
    radius: f32,
    radius_lg: f32,
    space: f32,
    body: FontRole,
    font_size: f32,
}

/// A button variant before its hover and pressed effects are worked out.
struct ButtonParts {
    fill: Stops,
    ink: Rgba,
    border_width: f32,
    border_color: Rgba,
    ring: Option<Rgba>,
    outline_color: Rgba,
    radius: f32,
    weight: i32,
    shadow: ShadowLook,
    edge: super::schema::Edge,
    hover: Hover,
    pressed: Pressed,
}

/// A two-stop gradient: start colour, end colour and angle in degrees.
type Stops = (Rgba, Rgba, f32);

fn solid(c: Rgba) -> Stops {
    (c, c, 180.0)
}

fn fill(f: Stops) -> Fill {
    Fill {
        from: f.0.to_slint(),
        to: f.1.to_slint(),
        angle: f.2,
    }
}

fn shadow(s: &Shadow, p: &Palette) -> ShadowLook {
    match s {
        Shadow::None => ShadowLook::default(),
        Shadow::Drop { x, y, blur, color } => ShadowLook {
            x: x.0,
            y: y.0,
            blur: blur.0,
            color: color.resolve(p).to_slint(),
        },
    }
}

fn edge(e: super::schema::Edge) -> crate::Edge {
    match e {
        super::schema::Edge::Flat => crate::Edge::Flat,
        super::schema::Edge::Raised => crate::Edge::Raised,
        super::schema::Edge::Sunken => crate::Edge::Sunken,
    }
}

fn typeface(role: FontRole) -> Typeface {
    match role {
        FontRole::Sans => Typeface::Sans,
        FontRole::Serif => Typeface::Serif,
        FontRole::Mono => Typeface::Mono,
    }
}

/// A background as a fill over the whole element, plus a band from the top
/// edge for gradients that end at a given length.
fn background(b: &Background, p: &Palette) -> (Stops, Option<Stops>) {
    match b {
        Background::Solid { color } => (solid(color.resolve(p)), None),
        Background::VerticalGradient {
            from,
            to,
            length: Some(length),
        } => {
            let (from, to) = (from.resolve(p), to.resolve(p));
            (solid(to), Some((from, to, length.0)))
        }
        Background::VerticalGradient { from, to, .. } => {
            ((from.resolve(p), to.resolve(p), 180.0), None)
        }
        Background::HorizontalGradient { from, to } => {
            ((from.resolve(p), to.resolve(p), 90.0), None)
        }
        Background::Translucent { color, opacity } => {
            let c = color.resolve(p);
            (solid(c.with_alpha(c.a * opacity.0)), None)
        }
    }
}

impl Context<'_> {
    fn radius(&self, r: Radius) -> f32 {
        match r {
            Radius::Px(px) => px.0,
            // Slint clamps a radius to half the shorter side.
            Radius::Full => 999.0,
        }
    }

    fn corner(&self, r: f32) -> f32 {
        if self.square { 0.0 } else { r }
    }

    fn region(&self, global: &Palette, t: Option<&RegionTokens>, kind: RegionKind) -> RegionLook {
        let mut p = global.clone();
        if let Some(t) = t {
            if let Some(rp) = &t.palette {
                let (bg, ink, ink_2) = (
                    rp.bg.resolve(global),
                    rp.ink.resolve(global),
                    rp.ink_2.resolve(global),
                );
                p.set(Token::Surface2, bg);
                p.set(Token::Surface, ink.mix(bg, 0.10));
                p.set(Token::Line, ink.mix(bg, 0.14));
                p.set(Token::Ink, ink);
                p.set(Token::Ink2, ink_2);
                p.set(Token::Ink3, ink_2);
            }
            if let Some(ink) = &t.ink {
                let ink = ink.resolve(global);
                for token in [Token::Ink, Token::Ink2, Token::Ink3] {
                    p.set(token, ink);
                }
            }
            if let Some(accent) = &t.accent {
                p.set(Token::Accent, accent.resolve(global));
            }
            if let Some(focus) = &t.focus {
                p.set(Token::Focus, focus.resolve(global));
            }
        }

        let default_bg = match kind {
            RegionKind::Main => Token::Bg,
            RegionKind::Edge => Token::Surface2,
        };
        let (region_fill, band) = match t.and_then(|t| t.background.as_ref()) {
            Some(b) => background(b, &p),
            None => (solid(p.get(default_bg)), None),
        };
        let band = band.unwrap_or((Rgba::TRANSPARENT, Rgba::TRANSPARENT, 0.0));
        let separator = t.and_then(|t| t.separator).unwrap_or(match kind {
            RegionKind::Main => Separator::None,
            RegionKind::Edge => Separator::Line,
        });
        let separator_color = t
            .and_then(|t| t.separator_color.as_ref())
            .map_or(p.get(Token::Line), |c| c.resolve(&p));

        RegionLook {
            fill: fill(region_fill),
            band_from: band.0.to_slint(),
            band_to: band.1.to_slint(),
            band_length: band.2,
            separator: match separator {
                Separator::Line => crate::SeparatorStyle::Line,
                Separator::None => crate::SeparatorStyle::None,
                Separator::LineAndShadow => crate::SeparatorStyle::LineAndShadow,
            },
            separator_color: separator_color.to_slint(),
            edge: edge(t.and_then(|t| t.edge).unwrap_or_default()),
            button: self.buttons(&p),
            icon_button: self.icon_button(&p),
            chip: self.chip(&p),
            field: self.field(&p),
            check: self.check(&p),
            card: self.card(&p),
            heading: self.heading(&p),
            nav_item: self.nav_item(&p),
            sidebar_heading: self.sidebar_heading(&p),
            tab: self.tab(&p),
            overlay: self.overlay(&p),
            task_row: self.task_row(&p),
            prose: self.prose(),
            palette: palette_look(&p),
        }
    }

    fn task_row(&self, p: &Palette) -> TaskRowLook {
        let t = self.theme.components.task_row.clone().unwrap_or_default();
        TaskRowLook {
            radius: self.corner(t.radius.map_or(self.radius, |r| self.radius(r))),
            divider: match t.divider.unwrap_or(Divider::Solid) {
                Divider::None => DividerStyle::None,
                Divider::Solid => DividerStyle::Solid,
                Divider::Dotted => DividerStyle::Dotted,
            },
            divider_color: t
                .divider_color
                .as_ref()
                .map_or(p.get(Token::Line), |c| c.resolve(p))
                .to_slint(),
            hover_fill: t
                .hover_bg
                .as_ref()
                .map_or(p.get(Token::Surface2), |c| c.resolve(p))
                .to_slint(),
            hover_ink: t
                .hover_ink
                .as_ref()
                .map_or(p.get(Token::Ink), |c| c.resolve(p))
                .to_slint(),
            meta_face: typeface(t.meta_font.unwrap_or(self.body)),
            meta_size: t.meta_size.map_or(12.0, |s| s.0),
        }
    }

    fn prose(&self) -> ProseLook {
        let t = self.theme.components.prose.clone().unwrap_or_default();
        ProseLook {
            face: typeface(t.font.unwrap_or(self.body)),
            size: t.size.map_or(self.font_size, |s| s.0),
            line_height: t.line_height.map_or(1.5, |l| l.0),
        }
    }

    fn buttons(&self, p: &Palette) -> ButtonSet {
        let tokens = self.theme.components.button.as_ref();
        let look = |variant| self.button(p, variant, tokens);
        ButtonSet {
            primary: look(Variant::Primary),
            default: look(Variant::Default),
            danger: look(Variant::Danger),
            quiet: look(Variant::Quiet),
            brackets: tokens.and_then(|t| t.brackets).unwrap_or(false),
        }
    }

    fn button(&self, p: &Palette, variant: Variant, tokens: Option<&ButtonTokens>) -> ButtonLook {
        use Token::*;
        let c = |t: Token| p.get(t);
        let tint = |bg: Token, ink: Option<Token>| Hover::Background {
            bg: Some(ColorExpr::Token(bg)),
            ink: ink.map(ColorExpr::Token),
        };
        let mut b = ButtonParts {
            fill: solid(c(Bg)),
            ink: c(Ink),
            border_width: 1.0,
            border_color: c(LineStrong),
            ring: None,
            outline_color: Rgba::TRANSPARENT,
            radius: self.radius,
            weight: 400,
            shadow: ShadowLook::default(),
            edge: super::schema::Edge::Flat,
            hover: tint(Surface, None),
            pressed: Pressed::Scale,
        };
        match variant {
            Variant::Default => {}
            Variant::Primary => {
                b.fill = solid(c(Accent));
                b.border_color = c(Accent);
                b.ink = c(AccentInk);
                b.hover = Hover::Brightness {
                    factor: super::schema::Factor(1.08),
                };
            }
            Variant::Danger => {
                b.ink = c(Danger);
                b.border_color = c(Line);
                b.hover = tint(DangerBg, None);
            }
            Variant::Quiet => {
                b.fill = solid(Rgba::TRANSPARENT);
                b.border_color = Rgba::TRANSPARENT;
                b.ink = c(Ink2);
                b.hover = tint(Surface2, Some(Ink));
            }
        }

        let own = tokens.and_then(|t| match variant {
            Variant::Primary => t.primary.as_ref(),
            Variant::Default => t.default.as_ref(),
            Variant::Danger => t.danger.as_ref(),
            Variant::Quiet => t.quiet.as_ref(),
        });
        for t in [tokens.and_then(|t| t.all.as_ref()), own]
            .into_iter()
            .flatten()
        {
            self.apply_button(&mut b, t, p);
        }

        if let Some(ring) = b.ring {
            b.border_width = 0.5;
            b.border_color = ring;
        }
        let (hover_fill, hover_ink, hover_scale) = match &b.hover {
            Hover::Background { bg, ink } => (
                bg.as_ref().map_or(b.fill, |bg| solid(bg.resolve(p))),
                ink.as_ref().map_or(b.ink, |ink| ink.resolve(p)),
                1.0,
            ),
            Hover::Brightness { factor } => (
                (
                    b.fill.0.brightness(factor.0),
                    b.fill.1.brightness(factor.0),
                    b.fill.2,
                ),
                b.ink,
                1.0,
            ),
            Hover::Scale { factor, bg } => (
                bg.as_ref().map_or(b.fill, |bg| solid(bg.resolve(p))),
                b.ink,
                factor.0,
            ),
            Hover::Invert => (solid(c(Ink)), c(Bg), 1.0),
            Hover::None => (b.fill, b.ink, 1.0),
        };
        let (pressed_scale, pressed_edge) = match b.pressed {
            Pressed::Scale => (0.97, b.edge),
            Pressed::Sunken => (1.0, super::schema::Edge::Sunken),
            Pressed::None => (1.0, b.edge),
        };
        ButtonLook {
            fill: fill(b.fill),
            ink: b.ink.to_slint(),
            border_width: b.border_width,
            border_color: b.border_color.to_slint(),
            outline_color: b.outline_color.to_slint(),
            radius: self.corner(b.radius),
            weight: b.weight,
            shadow: b.shadow,
            edge: edge(b.edge),
            hover_fill: fill(hover_fill),
            hover_ink: hover_ink.to_slint(),
            hover_scale,
            pressed_scale,
            pressed_edge: edge(pressed_edge),
        }
    }

    fn apply_button(&self, b: &mut ButtonParts, t: &ButtonVariantTokens, p: &Palette) {
        if let Some(r) = t.radius {
            b.radius = self.radius(r);
        }
        if let Some(w) = t.weight {
            b.weight = i32::from(w.0);
        }
        if let Some(bg) = &t.background {
            b.fill = background(bg, p).0;
        }
        if let Some(ink) = &t.ink {
            b.ink = ink.resolve(p);
        }
        if let Some(w) = t.border_width {
            b.border_width = w.0;
        }
        if let Some(c) = &t.border_color {
            b.border_color = c.resolve(p);
        }
        if let Some(c) = &t.ring {
            b.ring = Some(c.resolve(p));
        }
        if let Some(c) = &t.outline_color {
            b.outline_color = c.resolve(p);
        }
        if let Some(s) = &t.shadow {
            b.shadow = shadow(s, p);
        }
        if let Some(e) = t.edge {
            b.edge = e;
        }
        if let Some(h) = &t.hover {
            b.hover = h.clone();
        }
        if let Some(pr) = t.pressed {
            b.pressed = pr;
        }
    }

    fn icon_button(&self, p: &Palette) -> IconButtonLook {
        let t = self
            .theme
            .components
            .icon_button
            .clone()
            .unwrap_or_default();
        let resolve =
            |c: &Option<ColorExpr>, stock: Rgba| c.as_ref().map_or(stock, |c| c.resolve(p));
        let edge_value = t.edge.unwrap_or_default();
        let (pressed_scale, pressed_edge) = match t.pressed.unwrap_or(Pressed::Scale) {
            Pressed::Scale => (0.97, edge_value),
            Pressed::Sunken => (1.0, super::schema::Edge::Sunken),
            Pressed::None => (1.0, edge_value),
        };
        IconButtonLook {
            fill: resolve(&t.bg, Rgba::TRANSPARENT).to_slint(),
            ink: resolve(&t.ink, p.get(Token::Ink2)).to_slint(),
            edge: edge(edge_value),
            pressed_edge: edge(pressed_edge),
            pressed_scale,
        }
    }

    fn chip(&self, p: &Palette) -> ChipLook {
        let t = self.theme.components.chip.clone().unwrap_or_default();
        let outline = t.style == Some(ChipStyle::Outline);
        let fill = match (&t.bg, outline) {
            (Some(bg), _) => bg.resolve(p),
            (None, true) => Rgba::TRANSPARENT,
            (None, false) => p.get(Token::Surface),
        };
        let marker = t
            .tag_marker_color
            .as_ref()
            .map_or(p.get(Token::Ink3), |c| c.resolve(p));
        let opacity = t.tag_marker_opacity.map_or(0.6, |o| o.0);
        ChipLook {
            fill: fill.to_slint(),
            ink: t
                .ink
                .as_ref()
                .map_or(p.get(Token::Ink2), |c| c.resolve(p))
                .to_slint(),
            border_width: if outline { 1.0 } else { 0.0 },
            border_color: p.get(Token::Line).to_slint(),
            radius: self.corner(t.radius.map_or(999.0, |r| self.radius(r))),
            weight: t.weight.map_or(400, |w| i32::from(w.0)),
            edge: edge(t.edge.unwrap_or_default()),
            tag_marker_color: marker.with_alpha(marker.a * opacity).to_slint(),
        }
    }

    fn field(&self, p: &Palette) -> FieldLook {
        let c = &self.theme.components;
        let t = c.text_input.clone().unwrap_or_default();
        let radius = t.radius.map_or(self.radius, |r| self.radius(r));
        let search = c
            .search_box
            .as_ref()
            .and_then(|s| s.radius)
            .map_or(radius, |r| self.radius(r));
        FieldLook {
            fill: t
                .bg
                .as_ref()
                .map_or(p.get(Token::Bg), |c| c.resolve(p))
                .to_slint(),
            ink: t
                .ink
                .as_ref()
                .map_or(p.get(Token::Ink), |c| c.resolve(p))
                .to_slint(),
            border_width: t.border_width.map_or(1.0, |w| w.0),
            // The stock line colour is under 3:1 against the background, too
            // faint for the edge of an input (WCAG 1.4.11).
            border_color: p.get(Token::LineStrong).to_slint(),
            radius: self.corner(radius),
            search_radius: self.corner(search),
            edge: edge(t.edge.unwrap_or_default()),
        }
    }

    fn check(&self, p: &Palette) -> CheckLook {
        let t = self
            .theme
            .components
            .check_button
            .clone()
            .unwrap_or_default();
        CheckLook {
            border_width: t.border_width.map_or(1.5, |w| w.0),
            fill: t
                .bg
                .as_ref()
                .map_or(p.get(Token::Bg), |c| c.resolve(p))
                .to_slint(),
            edge: edge(t.edge.unwrap_or_default()),
            on_fill: t
                .on_bg
                .as_ref()
                .map_or(p.get(Token::Accent), |c| c.resolve(p))
                .to_slint(),
            on_ink: t
                .on_ink
                .as_ref()
                .map_or(p.get(Token::AccentInk), |c| c.resolve(p))
                .to_slint(),
        }
    }

    fn card(&self, p: &Palette) -> CardLook {
        let t = self.theme.components.card.clone().unwrap_or_default();
        let g = &self.theme.global;
        let bg = t.bg.as_ref().map_or(p.get(Token::Bg), |c| c.resolve(p));
        let (border_width, border_color) = match &t.ring {
            Some(ring) => (0.5, ring.resolve(p)),
            None => (
                t.border_width.map_or(1.0, |w| w.0),
                t.border_color
                    .as_ref()
                    .map_or(p.get(Token::Line), |c| c.resolve(p)),
            ),
        };
        let title_size = 17.0;
        CardLook {
            fill: bg.to_slint(),
            hover_fill: t.hover_bg.as_ref().map_or(bg, |c| c.resolve(p)).to_slint(),
            border_width,
            border_color: border_color.to_slint(),
            radius: self.corner(t.radius.map_or(self.radius_lg, |r| self.radius(r))),
            shadow: t.shadow.as_ref().map(|s| shadow(s, p)).unwrap_or_default(),
            edge: edge(t.edge.unwrap_or_default()),
            padding: self.space * 2.5,
            title_weight: g.heading_weight.map_or(600, |w| i32::from(w.0)),
            title_letter_spacing: g.heading_letter_spacing.map_or(0.0, |e| e.0 * title_size),
        }
    }

    fn heading(&self, p: &Palette) -> HeadingLook {
        let c = &self.theme.components;
        let g = &self.theme.global;
        let t = c.page_heading.clone().unwrap_or_default();
        let size = t.size.map_or(26.0, |s| s.0);
        let divider = match c.page_header.as_ref().and_then(|h| h.divider) {
            Some(Divider::Solid | Divider::Dotted) => p.get(Token::Line),
            Some(Divider::None) | None => Rgba::TRANSPARENT,
        };
        HeadingLook {
            size,
            weight: t
                .weight
                .or(g.heading_weight)
                .map_or(600, |w| i32::from(w.0)),
            letter_spacing: t
                .letter_spacing
                .or(g.heading_letter_spacing)
                .map_or(-0.01, |e| e.0)
                * size,
            ink: p.get(Token::Ink).to_slint(),
            prefix: t.prefix.as_ref().map_or("", |s| s.as_str()).into(),
            prefix_color: t
                .prefix_color
                .as_ref()
                .map_or(p.get(Token::Accent), |c| c.resolve(p))
                .to_slint(),
            divider: divider.to_slint(),
        }
    }

    fn nav_item(&self, p: &Palette) -> NavItemLook {
        let t = self.theme.components.nav_item.clone().unwrap_or_default();
        let color = |c: &Option<ColorExpr>, stock: Rgba| c.as_ref().map_or(stock, |c| c.resolve(p));
        let (pad_y, pad_x) = t.padding.map_or((6.0, 8.0), |pd| (pd.0.0, pd.1.0));
        let weight = t.weight.map_or(400, |w| i32::from(w.0));
        let ink = p.get(Token::Ink2);
        let glyph = p.get(Token::Ink3);
        let hover_ink = color(&t.hover_ink, p.get(Token::Ink));
        let current_ink = color(&t.current_ink, p.get(Token::Ink));
        let mut look = NavItemLook {
            padding_y: pad_y,
            padding_x: pad_x,
            size: t.size.map_or(14.0, |s| s.0),
            weight,
            radius: self.corner(t.radius.map_or(self.radius, |r| self.radius(r))),
            ink: ink.to_slint(),
            glyph: glyph.to_slint(),
            hover_fill: color(&t.hover_bg, p.get(Token::Surface)).to_slint(),
            hover_ink: hover_ink.to_slint(),
            hover_glyph: color(&t.hover_glyph, glyph).to_slint(),
            current_fill: color(&t.current_bg, p.get(Token::Surface)).to_slint(),
            current_ink: current_ink.to_slint(),
            current_weight: t.current_weight.map_or(weight.max(500), |w| i32::from(w.0)),
            current_glyph: color(&t.current_glyph, p.get(Token::Accent)).to_slint(),
            count_mono: t.count_font == Some(FontRole::Mono),
            ..NavItemLook::default()
        };
        match &t.current_bar {
            None | Some(NavBar::None) => {}
            Some(NavBar::Centred {
                color,
                width,
                length,
            }) => {
                look.bar = NavBarStyle::Centred;
                look.bar_color = color.resolve(p).to_slint();
                look.bar_width = width.0;
                look.bar_length = length.0;
            }
            Some(NavBar::FullHeight {
                color,
                width,
                inset,
            }) => {
                look.bar = NavBarStyle::FullHeight;
                look.bar_color = color.resolve(p).to_slint();
                look.bar_width = width.0;
                look.bar_inset = inset.0;
            }
        }
        look
    }

    fn sidebar_heading(&self, p: &Palette) -> SidebarHeadingLook {
        let t = self
            .theme
            .components
            .sidebar_heading
            .clone()
            .unwrap_or_default();
        let size = t.size.map_or(12.0, |s| s.0);
        SidebarHeadingLook {
            size,
            weight: t.weight.map_or(600, |w| i32::from(w.0)),
            ink: t
                .ink
                .as_ref()
                .map_or(p.get(Token::Ink3), |c| c.resolve(p))
                .to_slint(),
            upper: t.case == Some(Case::Upper),
            letter_spacing: t.letter_spacing.map_or(0.0, |e| e.0 * size),
            prefix: t.prefix.as_ref().map_or("", |s| s.as_str()).into(),
        }
    }

    fn tab(&self, p: &Palette) -> TabLook {
        let t = self.theme.components.tab.clone().unwrap_or_default();
        let color = |c: &Option<ColorExpr>, stock: Rgba| c.as_ref().map_or(stock, |c| c.resolve(p));
        TabLook {
            ink: color(&t.ink, p.get(Token::Ink2)).to_slint(),
            border_width: t.border_width.map_or(1.0, |w| w.0),
            border_color: p.get(Token::Line).to_slint(),
            radius: self.corner(self.radius),
            style: match t.selected_style.unwrap_or(TabSelectedStyle::Lifted) {
                TabSelectedStyle::Lifted => TabStyle::Lifted,
                TabSelectedStyle::Underline => TabStyle::Underline,
                TabSelectedStyle::Raised => TabStyle::Raised,
                TabSelectedStyle::Plain => TabStyle::Plain,
            },
            selected_fill: color(&t.selected_bg, p.get(Token::Bg)).to_slint(),
            selected_ink: color(&t.selected_ink, p.get(Token::Ink)).to_slint(),
            selected_weight: t.selected_weight.map_or(400, |w| i32::from(w.0)),
            marker: color(&t.selected_marker_color, p.get(Token::Accent)).to_slint(),
            shadow: t
                .selected_shadow
                .as_ref()
                .map(|s| shadow(s, p))
                .unwrap_or_default(),
            ring: color(&t.selected_ring, Rgba::TRANSPARENT).to_slint(),
            edge: edge(t.selected_edge.unwrap_or_default()),
            prefix: t.selected_prefix.as_ref().map_or("", |s| s.as_str()).into(),
        }
    }

    fn overlay(&self, p: &Palette) -> OverlayLook {
        let g = &self.theme.global;
        OverlayLook {
            fill: p.get(Token::Bg).to_slint(),
            border_color: p.get(Token::LineStrong).to_slint(),
            radius: self.corner(self.radius),
            radius_lg: self.corner(self.radius_lg),
            shadow: g.overlay_shadow.as_ref().map_or_else(
                || ShadowLook {
                    x: 0.0,
                    y: 4.0,
                    blur: 12.0,
                    color: Rgba::rgb(0x000000).with_alpha(0.18).to_slint(),
                },
                |s| shadow(s, p),
            ),
            edge: edge(g.overlay_edge.unwrap_or_default()),
        }
    }
}

fn palette_look(p: &Palette) -> crate::ColorPalette {
    let c = |t: Token| p.get(t).to_slint();
    use Token::*;
    crate::ColorPalette {
        bg: c(Bg),
        surface: c(Surface),
        surface_2: c(Surface2),
        line: c(Line),
        line_strong: c(LineStrong),
        ink: c(Ink),
        ink_2: c(Ink2),
        ink_3: c(Ink3),
        accent: c(Accent),
        accent_ink: c(AccentInk),
        accent_soft: c(AccentSoft),
        focus: c(Focus),
        link: c(Link),
        danger: c(Danger),
        danger_ink: c(DangerInk),
        danger_bg: c(DangerBg),
        ok: c(Ok),
        ok_bg: c(OkBg),
        warn: c(Warn),
        warn_bg: c(WarnBg),
        selection_bg: c(SelectionBg),
        selection_ink: c(SelectionInk),
    }
}
