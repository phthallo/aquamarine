//! The formulas of a graph's curves: numbers, variables, `+ - * / ^`, brackets
//! and the functions in [`FUNCTIONS`]. The app reads the same language
//! (`clients/app/src/drawing/formula.ts`); here it is checked, so that the
//! model is told what to put right.

pub(in crate::routes::ai) const LIMIT: usize = 200;
const DEPTH: usize = 20;
const FUNCTIONS: [(&str, usize); 15] = [
    ("sin", 1),
    ("cos", 1),
    ("tan", 1),
    ("asin", 1),
    ("acos", 1),
    ("atan", 1),
    ("exp", 1),
    ("ln", 1),
    ("log", 1),
    ("sqrt", 1),
    ("abs", 1),
    ("floor", 1),
    ("ceil", 1),
    ("min", 2),
    ("max", 2),
];
const CONSTANTS: [(&str, f64); 2] = [("pi", std::f64::consts::PI), ("e", std::f64::consts::E)];

/// Whether `name` can stand for a slider's value in a formula.
pub(in crate::routes::ai) fn is_variable(name: &str) -> bool {
    name.len() <= 16
        && name.starts_with(|c: char| c.is_ascii_alphabetic())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && !FUNCTIONS.iter().any(|(known, _)| *known == name)
        && !CONSTANTS.iter().any(|(known, _)| *known == name)
}

/// `text` with the signs of the language in place of those that a model may
/// write for them.
pub(in crate::routes::ai) fn plain(text: &str) -> String {
    text.replace("**", "^")
        .replace(['\u{2212}', '\u{2013}'], "-")
        .replace(['\u{00d7}', '\u{00b7}', '\u{22c5}'], "*")
        .replace('\u{00f7}', "/")
        .replace('\u{03c0}', "pi")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// The value of `text` where the variables are `vars`, not finite where it
/// has none, or what is wrong with it.
pub(in crate::routes::ai) fn value(text: &str, vars: &[(&str, f64)]) -> Result<f64, String> {
    if text.chars().count() > LIMIT {
        return Err(format!("is longer than {LIMIT} characters"));
    }
    let mut reader = Reader {
        text: text.as_bytes(),
        at: 0,
        vars,
    };
    let value = reader.sum(0)?;
    match reader.peek() {
        None => Ok(value),
        Some(_) => Err(reader.unread()),
    }
}

struct Reader<'a> {
    text: &'a [u8],
    at: usize,
    vars: &'a [(&'a str, f64)],
}

impl Reader<'_> {
    fn peek(&mut self) -> Option<u8> {
        while self.text.get(self.at) == Some(&b' ') {
            self.at += 1;
        }
        self.text.get(self.at).copied()
    }

    fn take(&mut self, sign: u8) -> bool {
        let found = self.peek() == Some(sign);
        self.at += usize::from(found);
        found
    }

    fn unread(&self) -> String {
        let rest = String::from_utf8_lossy(&self.text[self.at..]);
        let rest: String = rest.chars().take(20).collect();
        if rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '(') {
            format!("can't be read at \"{rest}\". Write * between things that are multiplied")
        } else if rest.is_empty() {
            "ends too soon".into()
        } else {
            format!(
                "can't be read at \"{rest}\". Use only numbers, variables, + - * / ^, brackets and functions"
            )
        }
    }

    fn sum(&mut self, depth: usize) -> Result<f64, String> {
        if depth > DEPTH {
            return Err("has too many brackets inside each other".into());
        }
        let mut left = self.product(depth)?;
        loop {
            if self.take(b'+') {
                left += self.product(depth)?;
            } else if self.take(b'-') {
                left -= self.product(depth)?;
            } else {
                return Ok(left);
            }
        }
    }

    fn product(&mut self, depth: usize) -> Result<f64, String> {
        let mut left = self.signed(depth)?;
        loop {
            if self.take(b'*') {
                left *= self.signed(depth)?;
            } else if self.take(b'/') {
                left /= self.signed(depth)?;
            } else {
                return Ok(left);
            }
        }
    }

    /// `-x^2` is `-(x^2)`, and `2^-x` is read too.
    fn signed(&mut self, depth: usize) -> Result<f64, String> {
        if depth > DEPTH {
            return Err("has too many signs or powers in a row".into());
        }
        if self.take(b'-') {
            return Ok(-self.signed(depth + 1)?);
        }
        let base = self.single(depth)?;
        if self.take(b'^') {
            return Ok(base.powf(self.signed(depth + 1)?));
        }
        Ok(base)
    }

    fn single(&mut self, depth: usize) -> Result<f64, String> {
        let Some(first) = self.peek() else {
            return Err(self.unread());
        };
        if self.take(b'(') {
            let inner = self.sum(depth + 1)?;
            return if self.take(b')') {
                Ok(inner)
            } else {
                Err("has a bracket that isn't closed".into())
            };
        }
        if first.is_ascii_digit() || first == b'.' {
            return self.number();
        }
        if !first.is_ascii_alphabetic() {
            return Err(self.unread());
        }
        let start = self.at;
        while self
            .text
            .get(self.at)
            .is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_')
        {
            self.at += 1;
        }
        let name = String::from_utf8_lossy(&self.text[start..self.at]).into_owned();
        if let Some((_, count)) = FUNCTIONS.iter().find(|(known, _)| *known == name) {
            return self.call(&name, *count, depth);
        }
        let known = self.vars.iter().chain(&CONSTANTS);
        known
            .clone()
            .find(|(known, _)| *known == name)
            .map(|(_, value)| *value)
            .ok_or_else(|| {
                format!(
                    "has \"{name}\", which is not x, a slider or a function. Add a slider with the name {name}, or write its number"
                )
            })
    }

    /// Digits with at most one point, and an exponent such as `e-3`.
    fn number(&mut self) -> Result<f64, String> {
        let start = self.at;
        let digits = |reader: &mut Self| {
            let from = reader.at;
            while reader.text.get(reader.at).is_some_and(u8::is_ascii_digit) {
                reader.at += 1;
            }
            reader.at > from
        };
        digits(self);
        if self.text.get(self.at) == Some(&b'.') {
            self.at += 1;
            digits(self);
        }
        let whole = self.at;
        if matches!(self.text.get(self.at), Some(b'e' | b'E')) {
            self.at += 1;
            if matches!(self.text.get(self.at), Some(b'+' | b'-')) {
                self.at += 1;
            }
            if !digits(self) {
                self.at = whole;
            }
        }
        let read = String::from_utf8_lossy(&self.text[start..self.at]);
        read.parse()
            .map_err(|_| format!("has \"{read}\", which is not a number"))
    }

    fn call(&mut self, name: &str, count: usize, depth: usize) -> Result<f64, String> {
        let wants = || {
            let of = if count == 1 { "(x)" } else { "(x, 1)" };
            format!("needs {name} written as {name}{of}")
        };
        if !self.take(b'(') {
            return Err(wants());
        }
        let first = self.sum(depth + 1)?;
        let second = if count == 2 {
            if !self.take(b',') {
                return Err(wants());
            }
            self.sum(depth + 1)?
        } else {
            0.0
        };
        if !self.take(b')') {
            return Err(wants());
        }
        Ok(match name {
            "sin" => first.sin(),
            "cos" => first.cos(),
            "tan" => first.tan(),
            "asin" => first.asin(),
            "acos" => first.acos(),
            "atan" => first.atan(),
            "exp" => first.exp(),
            "ln" => first.ln(),
            "log" => first.log10(),
            "sqrt" => first.sqrt(),
            "abs" => first.abs(),
            "floor" => first.floor(),
            "ceil" => first.ceil(),
            // As the app's: no value when either has none.
            _ if first.is_nan() || second.is_nan() => f64::NAN,
            "min" => first.min(second),
            _ => first.max(second),
        })
    }
}
