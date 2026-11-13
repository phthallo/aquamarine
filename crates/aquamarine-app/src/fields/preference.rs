//! One workspace preference shown as a `PreferenceControl`: what the
//! control needs from the field's description, and the JSON value each
//! change saves.

use aquamarine_core::preferences;
use aquamarine_kit::{CheckOption, IconName, OptionItem, SegmentOption};
use serde_json::{Number, Value};
use slint::{Color, ModelRc, VecModel};

use crate::{PreferenceKind, PreferenceRow, Swatch};

/// A preference as the settings groups describe it. `kind` is "segment",
/// "select", "timezone", "accent", "checks", "time", "number", "check",
/// "css" or "text"; `options` are (value, label) pairs, and for "accent"
/// (name, "#rrggbb").
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PreferenceField {
    pub key: String,
    pub label: String,
    pub kind: String,
    pub hint: Option<String>,
    pub options: Vec<(String, String)>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub unit: Option<String>,
}

impl PreferenceField {
    /// The core's description of a preference; a "timezone" lists the
    /// zones with `value`, the saved one, among them.
    pub fn of(field: &preferences::Field, value: &Value) -> PreferenceField {
        let options = match field.kind {
            "timezone" => preferences::timezone_options(value.as_str().unwrap_or_default()),
            _ => field
                .options
                .iter()
                .map(|(v, label)| (v.to_string(), label.to_string()))
                .collect(),
        };
        PreferenceField {
            key: field.key.into(),
            label: field.label.into(),
            kind: field.kind.into(),
            hint: field.hint.map(String::from),
            options,
            min: field.min.map(|n| n as f64),
            max: field.max.map(|n| n as f64),
            unit: field.unit.map(String::from),
        }
    }

    pub fn control(&self) -> PreferenceKind {
        match self.kind.as_str() {
            "segment" => PreferenceKind::Segment,
            "select" | "timezone" => PreferenceKind::Select,
            "accent" => PreferenceKind::Accent,
            "checks" => PreferenceKind::Checks,
            "time" => PreferenceKind::Time,
            "number" => PreferenceKind::Number,
            "check" => PreferenceKind::Check,
            "css" => PreferenceKind::Css,
            _ => PreferenceKind::Text,
        }
    }

    pub fn segments(&self) -> ModelRc<SegmentOption> {
        model(self.options.iter().map(|(_, label)| SegmentOption {
            label: label.as_str().into(),
            icon: IconName::None,
        }))
    }

    pub fn select_options(&self) -> ModelRc<OptionItem> {
        model(self.options.iter().map(|(_, label)| OptionItem {
            label: label.as_str().into(),
            detail: Default::default(),
            icon: IconName::None,
            disabled: false,
        }))
    }

    pub fn swatches(&self) -> ModelRc<Swatch> {
        model(self.options.iter().map(|(name, color)| Swatch {
            name: name.as_str().into(),
            color: hex(color).unwrap_or_default(),
        }))
    }

    /// The boxes of a "checks" preference, ticked as `value` says.
    pub fn checks(&self, value: &Value) -> ModelRc<CheckOption> {
        let chosen = chosen(value);
        model(self.options.iter().map(|(v, label)| CheckOption {
            label: label.as_str().into(),
            hint: Default::default(),
            checked: chosen.contains(v),
            disabled: false,
        }))
    }

    /// The settings row that shows this preference holding `value`.
    pub fn row(&self, value: &Value) -> PreferenceRow {
        PreferenceRow {
            label: self.label.as_str().into(),
            hint: self.hint.as_deref().unwrap_or_default().into(),
            kind: self.control(),
            segments: self.segments(),
            options: self.select_options(),
            swatches: self.swatches(),
            checks: self.checks(value),
            unit: self.unit.as_deref().unwrap_or_default().into(),
            selected: self.selected(value),
            text: self.text(value).into(),
            checked: value.as_bool() == Some(true),
        }
    }

    /// The option `value` is, or -1.
    pub fn selected(&self, value: &Value) -> i32 {
        let value = value.as_str().unwrap_or_default();
        self.options
            .iter()
            .position(|(v, _)| v == value)
            .map_or(-1, |i| i as i32)
    }

    /// The value of option `index`.
    pub fn value_of_selected(&self, index: i32) -> Option<Value> {
        let (value, _) = self.options.get(usize::try_from(index).ok()?)?;
        Some(Value::String(value.clone()))
    }

    /// The control's text for a text, time, number or css preference.
    pub fn text(&self, value: &Value) -> String {
        match value {
            Value::String(s) => s.clone(),
            Value::Number(n) => n.to_string(),
            _ => String::new(),
        }
    }

    /// The value of the control's text; a number outside `min` and `max`
    /// is brought inside, and one that does not parse saves nothing.
    pub fn value_of_text(&self, text: &str) -> Option<Value> {
        if self.control() != PreferenceKind::Number {
            return Some(Value::String(text.to_string()));
        }
        let mut n: f64 = text.trim().parse().ok()?;
        if let Some(min) = self.min {
            n = n.max(min);
        }
        if let Some(max) = self.max {
            n = n.min(max);
        }
        Some(if n.fract() == 0.0 && n.abs() < 1e15 {
            Value::Number((n as i64).into())
        } else {
            Value::Number(Number::from_f64(n)?)
        })
    }

    /// The value after box `index` of a "checks" preference is toggled.
    pub fn toggled(&self, value: &Value, index: i32, on: bool) -> Value {
        let mut chosen = chosen(value);
        if let Some((v, _)) = usize::try_from(index)
            .ok()
            .and_then(|i| self.options.get(i))
        {
            chosen.retain(|c| c != v);
            if on {
                chosen.push(v.clone());
            }
        }
        Value::Array(chosen.into_iter().map(Value::String).collect())
    }
}

fn chosen(value: &Value) -> Vec<String> {
    value
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

fn hex(color: &str) -> Option<Color> {
    let digits = color.strip_prefix('#')?;
    let rgb = u32::from_str_radix(digits, 16)
        .ok()
        .filter(|_| digits.len() == 6)?;
    Some(Color::from_rgb_u8(
        (rgb >> 16) as u8,
        (rgb >> 8) as u8,
        rgb as u8,
    ))
}

fn model<T: Clone + 'static>(items: impl Iterator<Item = T>) -> ModelRc<T> {
    ModelRc::new(VecModel::from(items.collect::<Vec<_>>()))
}
