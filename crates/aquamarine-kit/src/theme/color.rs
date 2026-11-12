//! Colour values in theme files and the palette they resolve against.
//!
//! A colour is written as one of:
//! - `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`
//! - `rgb(r, g, b)` or `rgba(r, g, b, a)`, channels 0 to 255 and alpha 0 to 1
//! - `transparent`
//! - a palette token name such as `ink` or `surface-2`
//! - `mix(a, b, n%)`: `n` percent of `a` and the rest of `b`, the same as
//!   CSS `color-mix(in srgb, a n%, b)`

use std::fmt;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// A colour with channels from 0 to 1.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rgba {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

impl Rgba {
    pub const TRANSPARENT: Rgba = Rgba {
        r: 0.0,
        g: 0.0,
        b: 0.0,
        a: 0.0,
    };

    pub const fn rgb(hex: u32) -> Rgba {
        Rgba {
            r: ((hex >> 16) & 0xff) as f32 / 255.0,
            g: ((hex >> 8) & 0xff) as f32 / 255.0,
            b: (hex & 0xff) as f32 / 255.0,
            a: 1.0,
        }
    }

    pub fn with_alpha(self, a: f32) -> Rgba {
        Rgba { a, ..self }
    }

    /// `weight` of `self` and the rest of `other`, mixed with premultiplied
    /// alpha as CSS `color-mix` does.
    pub fn mix(self, other: Rgba, weight: f32) -> Rgba {
        let (p, q) = (weight, 1.0 - weight);
        let a = self.a * p + other.a * q;
        if a <= 0.0 {
            return Rgba::TRANSPARENT;
        }
        let channel = |x: f32, y: f32| (x * self.a * p + y * other.a * q) / a;
        Rgba {
            r: channel(self.r, other.r),
            g: channel(self.g, other.g),
            b: channel(self.b, other.b),
            a,
        }
    }

    /// CSS `filter: brightness(factor)`.
    pub fn brightness(self, factor: f32) -> Rgba {
        Rgba {
            r: (self.r * factor).min(1.0),
            g: (self.g * factor).min(1.0),
            b: (self.b * factor).min(1.0),
            a: self.a,
        }
    }

    fn bytes(self) -> [u8; 4] {
        [self.r, self.g, self.b, self.a].map(|c| (c.clamp(0.0, 1.0) * 255.0).round() as u8)
    }

    pub fn to_slint(self) -> slint::Color {
        let [r, g, b, a] = self.bytes();
        slint::Color::from_argb_u8(a, r, g, b)
    }
}

impl fmt::Display for Rgba {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let [r, g, b, a] = self.bytes();
        write!(f, "#{r:02x}{g:02x}{b:02x}")?;
        if a != 255 {
            write!(f, "{a:02x}")?;
        }
        Ok(())
    }
}

macro_rules! tokens {
    ($($variant:ident => $name:literal,)*) => {
        /// A palette entry that colours in a theme file can refer to.
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum Token { $($variant,)* }

        impl Token {
            pub const ALL: [Token; [$($name,)*].len()] = [$(Token::$variant,)*];

            pub fn name(self) -> &'static str {
                match self { $(Token::$variant => $name,)* }
            }

            pub fn from_name(name: &str) -> Option<Token> {
                match name { $($name => Some(Token::$variant),)* _ => None }
            }
        }
    };
}

tokens! {
    Bg => "bg",
    Surface => "surface",
    Surface2 => "surface-2",
    Line => "line",
    LineStrong => "line-strong",
    Ink => "ink",
    Ink2 => "ink-2",
    Ink3 => "ink-3",
    Accent => "accent",
    AccentInk => "accent-ink",
    AccentSoft => "accent-soft",
    Focus => "focus",
    Link => "link",
    Danger => "danger",
    DangerInk => "danger-ink",
    DangerBg => "danger-bg",
    Ok => "ok",
    OkBg => "ok-bg",
    Warn => "warn",
    WarnBg => "warn-bg",
    SelectionBg => "selection-bg",
    SelectionInk => "selection-ink",
}

/// One colour per token.
#[derive(Clone, Debug, PartialEq)]
pub struct Palette([Rgba; Token::ALL.len()]);

impl Palette {
    pub fn from_fn(f: impl Fn(Token) -> Rgba) -> Palette {
        Palette(Token::ALL.map(f))
    }

    pub fn get(&self, token: Token) -> Rgba {
        self.0[token as usize]
    }

    pub fn set(&mut self, token: Token, color: Rgba) {
        self.0[token as usize] = color;
    }
}

/// A colour as written in a theme file.
#[derive(Clone, Debug, PartialEq)]
pub enum ColorExpr {
    Literal(Rgba),
    Token(Token),
    /// The first colour's share in percent, and the two colours.
    Mix(f32, Box<ColorExpr>, Box<ColorExpr>),
}

impl ColorExpr {
    pub fn resolve(&self, palette: &Palette) -> Rgba {
        match self {
            ColorExpr::Literal(c) => *c,
            ColorExpr::Token(t) => palette.get(*t),
            ColorExpr::Mix(percent, a, b) => {
                a.resolve(palette).mix(b.resolve(palette), percent / 100.0)
            }
        }
    }

    pub fn parse(text: &str) -> Result<ColorExpr, String> {
        let mut parser = Parser { rest: text.trim() };
        let expr = parser.expr()?;
        if !parser.rest.is_empty() {
            return Err(format!("unexpected {:?} after the colour", parser.rest));
        }
        Ok(expr)
    }
}

impl fmt::Display for ColorExpr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ColorExpr::Literal(c) if c.a == 0.0 => f.write_str("transparent"),
            ColorExpr::Literal(c) => write!(f, "{c}"),
            ColorExpr::Token(t) => f.write_str(t.name()),
            ColorExpr::Mix(percent, a, b) => write!(f, "mix({a}, {b}, {percent}%)"),
        }
    }
}

impl<'de> Deserialize<'de> for ColorExpr {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        ColorExpr::parse(&text)
            .map_err(|e| serde::de::Error::custom(format!("bad colour {text:?}: {e}")))
    }
}

impl Serialize for ColorExpr {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

const EXPECTED: &str = "expected #hex, rgb(), rgba(), transparent, mix() or a token name";

struct Parser<'a> {
    rest: &'a str,
}

impl Parser<'_> {
    fn eat(&mut self, s: &str) -> bool {
        match self.rest.strip_prefix(s) {
            Some(rest) => {
                self.rest = rest.trim_start();
                true
            }
            None => false,
        }
    }

    fn expect(&mut self, s: &str) -> Result<(), String> {
        if self.eat(s) {
            Ok(())
        } else {
            Err(format!("expected {s:?} at {:?}", self.rest))
        }
    }

    fn word(&mut self) -> &str {
        let end = self
            .rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '#' || c == '.'))
            .unwrap_or(self.rest.len());
        let (word, rest) = self.rest.split_at(end);
        self.rest = rest.trim_start();
        word
    }

    fn number(&mut self, min: f32, max: f32) -> Result<f32, String> {
        let word = self.word();
        let n: f32 = word
            .parse()
            .map_err(|_| format!("{word:?} is not a number"))?;
        if !(min..=max).contains(&n) {
            return Err(format!("{n} is outside {min} to {max}"));
        }
        Ok(n)
    }

    fn expr(&mut self) -> Result<ColorExpr, String> {
        if self.eat("mix(") {
            let a = self.expr()?;
            self.expect(",")?;
            let b = self.expr()?;
            self.expect(",")?;
            let percent = self.number(0.0, 100.0)?;
            self.expect("%")?;
            self.expect(")")?;
            return Ok(ColorExpr::Mix(percent, Box::new(a), Box::new(b)));
        }
        for (prefix, alpha) in [("rgba(", true), ("rgb(", false)] {
            if self.eat(prefix) {
                let r = self.number(0.0, 255.0)?;
                self.expect(",")?;
                let g = self.number(0.0, 255.0)?;
                self.expect(",")?;
                let b = self.number(0.0, 255.0)?;
                let a = if alpha {
                    self.expect(",")?;
                    self.number(0.0, 1.0)?
                } else {
                    1.0
                };
                self.expect(")")?;
                return Ok(ColorExpr::Literal(Rgba {
                    r: r / 255.0,
                    g: g / 255.0,
                    b: b / 255.0,
                    a,
                }));
            }
        }
        let word = self.word();
        if let Some(hex) = word.strip_prefix('#') {
            return hex_color(hex).ok_or_else(|| format!("{word:?} is not a hex colour"));
        }
        if word == "transparent" {
            return Ok(ColorExpr::Literal(Rgba::TRANSPARENT));
        }
        if let Some(token) = Token::from_name(word) {
            return Ok(ColorExpr::Token(token));
        }
        if word.is_empty() {
            Err(EXPECTED.to_string())
        } else {
            Err(format!("unknown token {word:?}; {EXPECTED}"))
        }
    }
}

fn hex_color(hex: &str) -> Option<ColorExpr> {
    if !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let digits: Vec<u8> = match hex.len() {
        3 | 4 => hex
            .chars()
            .map(|c| {
                let d = c.to_digit(16).unwrap() as u8;
                d * 17
            })
            .collect(),
        6 | 8 => (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect(),
        _ => return None,
    };
    let channel = |i: usize| f32::from(digits[i]) / 255.0;
    Some(ColorExpr::Literal(Rgba {
        r: channel(0),
        g: channel(1),
        b: channel(2),
        a: digits.get(3).map_or(1.0, |a| f32::from(*a) / 255.0),
    }))
}
