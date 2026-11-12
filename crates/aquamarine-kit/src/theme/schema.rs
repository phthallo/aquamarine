//! The theme file: global tokens per colour scheme, region overrides and
//! component tokens. Every field but the header is optional; what a theme
//! leaves out keeps the stock value. Unknown fields are refused.

use std::fmt;

use serde::de::{self, Deserializer, Visitor};
use serde::{Deserialize, Serialize, Serializer};

use super::color::ColorExpr;

/// The `format` marker. Version 1 files are the web client's theme exports.
pub const FORMAT: &str = "aquamarine-theme";
pub const VERSION: u32 = 2;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct ThemeFile {
    pub format: Format,
    pub version: Version,
    pub id: Id,
    pub name: Name,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub family: Option<Name>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<Name>,
    /// The scheme the theme is made for. Choosing the theme sets the scheme
    /// preference to it.
    pub scheme: SchemeChoice,
    #[serde(default)]
    pub colors: SchemeColors,
    #[serde(default)]
    pub global: GlobalTokens,
    #[serde(default)]
    pub regions: Regions,
    #[serde(default)]
    pub components: Components,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Format {
    #[serde(rename = "aquamarine-theme")]
    AquamarineTheme,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u32", into = "u32")]
pub struct Version(u32);

impl TryFrom<u32> for Version {
    type Error = String;
    fn try_from(v: u32) -> Result<Self, String> {
        match v {
            VERSION => Ok(Version(v)),
            1 => Err("version 1 theme files hold CSS; open them with the theme importer".into()),
            _ => Err(format!(
                "unsupported theme file version {v}, expected {VERSION}"
            )),
        }
    }
}

impl From<Version> for u32 {
    fn from(v: Version) -> u32 {
        v.0
    }
}

macro_rules! checked_string {
    ($name:ident, $check:expr, $what:literal) => {
        #[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(try_from = "String", into = "String")]
        pub struct $name(String);

        impl TryFrom<String> for $name {
            type Error = String;
            fn try_from(s: String) -> Result<Self, String> {
                let check: fn(&str) -> bool = $check;
                if check(&s) {
                    Ok($name(s))
                } else {
                    Err(format!(concat!("bad ", $what, " {:?}"), s))
                }
            }
        }

        impl From<$name> for String {
            fn from(v: $name) -> String {
                v.0
            }
        }

        impl $name {
            pub fn as_str(&self) -> &str {
                &self.0
            }
        }
    };
}

checked_string!(
    Id,
    |s| (1..=64).contains(&s.len())
        && s.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'),
    "id (1 to 64 of a-z, 0-9 and -)"
);
checked_string!(
    Name,
    |s| (1..=60).contains(&s.chars().count()) && !s.chars().any(char::is_control),
    "name (1 to 60 characters)"
);
checked_string!(
    Prefix,
    |s| (1..=4).contains(&s.chars().count()) && !s.chars().any(char::is_control),
    "prefix (1 to 4 characters)"
);
checked_string!(
    FamilyName,
    |s| (1..=64).contains(&s.len())
        && !s
            .chars()
            .any(|c| c.is_control() || matches!(c, '"' | '\'' | ',' | ';' | '{' | '}')),
    "font family name"
);

macro_rules! checked_number {
    ($name:ident, $min:expr, $max:expr, $what:literal) => {
        #[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
        #[serde(try_from = "f32", into = "f32")]
        pub struct $name(pub f32);

        impl TryFrom<f32> for $name {
            type Error = String;
            fn try_from(v: f32) -> Result<Self, String> {
                if v.is_finite() && ($min..=$max).contains(&v) {
                    Ok($name(v))
                } else {
                    Err(format!(
                        concat!($what, " {} is outside {} to {}"),
                        v, $min, $max
                    ))
                }
            }
        }

        impl From<$name> for f32 {
            fn from(v: $name) -> f32 {
                v.0
            }
        }
    };
}

checked_number!(Px, 0.0, 1000.0, "length in px");
checked_number!(Offset, -100.0, 100.0, "offset in px");
checked_number!(Em, -1.0, 1.0, "letter spacing in em");
checked_number!(Factor, 0.5, 2.0, "factor");
checked_number!(Opacity, 0.0, 1.0, "opacity");
checked_number!(LineHeight, 1.0, 3.0, "line height");

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u16", into = "u16")]
pub struct Weight(pub u16);

impl TryFrom<u16> for Weight {
    type Error = String;
    fn try_from(v: u16) -> Result<Self, String> {
        if (100..=900).contains(&v) {
            Ok(Weight(v))
        } else {
            Err(format!("font weight {v} is outside 100 to 900"))
        }
    }
}

impl From<Weight> for u16 {
    fn from(v: Weight) -> u16 {
        v.0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u32", into = "u32")]
pub struct Millis(pub u32);

impl TryFrom<u32> for Millis {
    type Error = String;
    fn try_from(v: u32) -> Result<Self, String> {
        if v <= 2000 {
            Ok(Millis(v))
        } else {
            Err(format!("duration {v} ms is over 2000"))
        }
    }
}

impl From<Millis> for u32 {
    fn from(v: Millis) -> u32 {
        v.0
    }
}

/// A corner radius in px, or `"full"` for pill and round shapes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Radius {
    Px(Px),
    Full,
}

impl Serialize for Radius {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Radius::Px(px) => serializer.serialize_f32(px.0),
            Radius::Full => serializer.serialize_str("full"),
        }
    }
}

impl<'de> Deserialize<'de> for Radius {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct RadiusVisitor;
        impl Visitor<'_> for RadiusVisitor {
            type Value = Radius;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a length in px or \"full\"")
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> Result<Radius, E> {
                Px::try_from(v as f32).map(Radius::Px).map_err(E::custom)
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Radius, E> {
                self.visit_f64(v as f64)
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Radius, E> {
                self.visit_f64(v as f64)
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Radius, E> {
                if v == "full" {
                    Ok(Radius::Full)
                } else {
                    Err(E::invalid_value(de::Unexpected::Str(v), &self))
                }
            }
        }
        deserializer.deserialize_any(RadiusVisitor)
    }
}

/// Font families in order of preference; the first installed one is used.
/// `serif`, `sans-serif`, `monospace`, `system-ui`, `ui-sans-serif`,
/// `ui-serif` and `ui-monospace` name the system's generic families.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<FamilyName>", into = "Vec<FamilyName>")]
pub struct FontStack(Vec<FamilyName>);

impl TryFrom<Vec<FamilyName>> for FontStack {
    type Error = String;
    fn try_from(v: Vec<FamilyName>) -> Result<Self, String> {
        if (1..=12).contains(&v.len()) {
            Ok(FontStack(v))
        } else {
            Err("a font stack lists 1 to 12 families".into())
        }
    }
}

impl From<FontStack> for Vec<FamilyName> {
    fn from(v: FontStack) -> Self {
        v.0
    }
}

impl FontStack {
    pub fn families(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(FamilyName::as_str)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SchemeChoice {
    Light,
    Dark,
    System,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FontRole {
    Sans,
    Serif,
    Mono,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Edge {
    #[default]
    Flat,
    Raised,
    Sunken,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Separator {
    Line,
    None,
    LineAndShadow,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Divider {
    None,
    Solid,
    Dotted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Case {
    AsWritten,
    Upper,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ChipStyle {
    Filled,
    Outline,
}

/// `square` sets every corner radius to 0, including pills and round
/// buttons, whatever the component tokens say.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Corners {
    Rounded,
    Square,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Pressed {
    /// Shrinks to 0.97 (0.9 for the check button).
    Scale,
    /// Swaps the edge to sunken.
    Sunken,
    None,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TabSelectedStyle {
    /// Background and border with rounded top corners.
    Lifted,
    /// A 2 px bar along the bottom in `selected-marker-color`.
    Underline,
    /// A ring and a soft shadow.
    Raised,
    Plain,
}

/// One drop shadow. CSS layers beyond the first become `ring` tokens (a
/// 0.5 px line around the component) or `edge` bevels.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "style", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Shadow {
    None,
    Drop {
        x: Offset,
        y: Offset,
        blur: Px,
        color: ColorExpr,
    },
}

/// How a region or a primary button is filled.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "style", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Background {
    Solid {
        color: ColorExpr,
    },
    /// Top to bottom. With `length`, the gradient ends that many px from the
    /// top and `to` fills the rest.
    VerticalGradient {
        from: ColorExpr,
        to: ColorExpr,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        length: Option<Px>,
    },
    /// Left to right.
    HorizontalGradient {
        from: ColorExpr,
        to: ColorExpr,
    },
    /// `color` at `opacity` over the window. Backdrop blur is not drawn.
    Translucent {
        color: ColorExpr,
        opacity: Opacity,
    },
}

/// What hovering a control does, from a fixed set.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "effect", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Hover {
    /// Changes the background and text to the given colours.
    Background {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bg: Option<ColorExpr>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ink: Option<ColorExpr>,
    },
    /// CSS `filter: brightness(factor)` on the background.
    Brightness {
        factor: Factor,
    },
    /// Grows by `factor`, optionally with a new background.
    Scale {
        factor: Factor,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bg: Option<ColorExpr>,
    },
    /// Background `ink` and text `bg`.
    Invert,
    None,
}

/// The selected nav item's indicator bar, from a fixed set.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "style", rename_all = "kebab-case", deny_unknown_fields)]
pub enum NavBar {
    None,
    /// A bar of fixed `length`, centred on the item, 8 px left of it.
    Centred {
        color: ColorExpr,
        width: Px,
        length: Px,
    },
    /// A bar the item's height less `inset` at each end, 8 px left of it.
    FullHeight {
        color: ColorExpr,
        width: Px,
        inset: Px,
    },
}

/// Vertical and horizontal padding in px.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Padding(pub Px, pub Px);

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SchemeColors {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub light: Option<ColorTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dark: Option<ColorTokens>,
}

/// Overrides of the stock palette for one scheme. Each value may refer to
/// tokens listed before it; later ones see the stock value.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct ColorTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bg: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface_2: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink_2: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent_ink: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub danger: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub danger_ink: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub danger_bg: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ok: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ok_bg: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warn: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warn_bg: Option<ColorExpr>,
    /// Derived from `accent` unless set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent_soft: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focus: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<ColorExpr>,
    /// Derived from `line` unless set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_strong: Option<ColorExpr>,
    /// Derived from `ink-2` unless set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink_3: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection_bg: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection_ink: Option<ColorExpr>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct GlobalTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<Px>,
    /// `radius` + 4 unless set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius_lg: Option<Px>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corners: Option<Corners>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_sans: Option<FontStack>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_serif: Option<FontStack>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_mono: Option<FontStack>,
    /// Replaces the font preference.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<FontRole>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size: Option<Px>,
    /// Page, prose and card headings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heading_font: Option<FontRole>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heading_weight: Option<Weight>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heading_letter_spacing: Option<Em>,
    /// Dialogs, menus, popovers and drag previews.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlay_shadow: Option<Shadow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlay_edge: Option<Edge>,
    /// Comfortable density values; compact uses three quarters of `space`
    /// and four fifths of `row`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub space: Option<Px>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row: Option<Px>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motion: Option<MotionTokens>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct MotionTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub short: Option<Millis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub medium: Option<Millis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub long: Option<Millis>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct Regions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidebar: Option<RegionTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status_bar: Option<RegionTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_strip: Option<RegionTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub main: Option<RegionTokens>,
}

/// Overrides inside one region. Colours here resolve against the global
/// palette; components in the region resolve against the region's palette.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct RegionTokens {
    /// Recolours the region from three colours: `surface-2` becomes `bg`,
    /// `surface` and `line` are `ink` mixed into `bg` at 10% and 14%, and
    /// `ink-3` follows `ink-2`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub palette: Option<RegionPalette>,
    /// Defaults to `bg` in the main area and `surface-2` elsewhere.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<Background>,
    /// Text colour of everything in the region (`ink`, `ink-2`, `ink-3`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focus: Option<ColorExpr>,
    /// The border towards the main area. Defaults to `line`, `none` in the
    /// main area.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub separator: Option<Separator>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub separator_color: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<Edge>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct RegionPalette {
    pub bg: ColorExpr,
    pub ink: ColorExpr,
    pub ink_2: ColorExpr,
}

/// Component tokens. Colours resolve against the palette of the region the
/// component is in.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct Components {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub button: Option<ButtonTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_button: Option<IconButtonTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chip: Option<ChipTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card: Option<CardTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_row: Option<TaskRowTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nav_item: Option<NavItemTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidebar_heading: Option<SidebarHeadingTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_switcher: Option<WorkspaceSwitcherTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab: Option<TabTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_header: Option<PageHeaderTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_heading: Option<PageHeadingTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prose: Option<ProseTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_input: Option<TextInputTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search_box: Option<SearchBoxTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check_button: Option<CheckButtonTokens>,
}

/// Tokens for every button variant (`all`), then per-variant overrides.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct ButtonTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub all: Option<ButtonVariantTokens>,
    /// Wraps the label in `[` and `]`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brackets: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary: Option<ButtonVariantTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<ButtonVariantTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub danger: Option<ButtonVariantTokens>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quiet: Option<ButtonVariantTokens>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct ButtonVariantTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<Radius>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<Weight>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<Background>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border_width: Option<Px>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border_color: Option<ColorExpr>,
    /// A 0.5 px line drawn in place of the border.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ring: Option<ColorExpr>,
    /// A 1 px line inset by 1 px.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outline_color: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shadow: Option<Shadow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<Edge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hover: Option<Hover>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pressed: Option<Pressed>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct IconButtonTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bg: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<Edge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pressed: Option<Pressed>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct ChipTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<Radius>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<ChipStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bg: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<Weight>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<Edge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag_marker_color: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag_marker_opacity: Option<Opacity>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct CardTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bg: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hover_bg: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<Radius>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border_width: Option<Px>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border_color: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ring: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shadow: Option<Shadow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<Edge>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct TaskRowTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<Radius>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub divider: Option<Divider>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub divider_color: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hover_bg: Option<ColorExpr>,
    /// Text colour of the title and meta on hover.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hover_ink: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta_font: Option<FontRole>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta_size: Option<Px>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct NavItemTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub padding: Option<Padding>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<Px>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<Weight>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<Radius>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hover_bg: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hover_ink: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hover_glyph: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_bg: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_ink: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_weight: Option<Weight>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_glyph: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_bar: Option<NavBar>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count_font: Option<FontRole>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct SidebarHeadingTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<Px>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<Weight>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub case: Option<Case>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub letter_spacing: Option<Em>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prefix: Option<Prefix>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct WorkspaceSwitcherTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name_size: Option<Px>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name_weight: Option<Weight>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct TabTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border_width: Option<Px>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_style: Option<TabSelectedStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_bg: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_ink: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_weight: Option<Weight>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_marker_color: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_shadow: Option<Shadow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_ring: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_edge: Option<Edge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_prefix: Option<Prefix>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct PageHeaderTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub divider: Option<Divider>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct PageHeadingTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<Px>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<Weight>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub letter_spacing: Option<Em>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prefix: Option<Prefix>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prefix_color: Option<ColorExpr>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct ProseTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<FontRole>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<Px>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_height: Option<LineHeight>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct TextInputTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<Radius>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bg: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border_width: Option<Px>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<Edge>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct SearchBoxTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<Radius>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case")]
pub struct CheckButtonTokens {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border_width: Option<Px>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bg: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<Edge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_bg: Option<ColorExpr>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_ink: Option<ColorExpr>,
}
