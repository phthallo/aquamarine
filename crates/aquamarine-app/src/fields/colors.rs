//! The colours a tag or project can have: the server's `Project::COLORS`,
//! drawn with the kit's accent of the same name.

use slint::{Color, ModelRc, VecModel};

use crate::Swatch;

pub const COLORS: [(&str, &str, u32); 7] = [
    ("gray", "Gray", 0x4e4e49),
    ("blue", "Blue", 0x2f5fd0),
    ("teal", "Teal", 0x0f7f82),
    ("green", "Green", 0x2b7a45),
    ("amber", "Amber", 0xa35f07),
    ("rose", "Rose", 0xbf3a5a),
    ("violet", "Violet", 0x6243c9),
];

/// For `ColorChoice`'s `swatches`, in [`COLORS`] order.
pub fn swatches() -> ModelRc<Swatch> {
    let swatches: Vec<Swatch> = COLORS
        .iter()
        .map(|(_, name, rgb)| Swatch {
            name: (*name).into(),
            color: rgb_color(*rgb),
        })
        .collect();
    ModelRc::new(VecModel::from(swatches))
}

/// The colour drawn for a saved colour name.
pub fn color_of(name: &str) -> Color {
    rgb_color(COLORS[index_of(name) as usize].2)
}

fn rgb_color(rgb: u32) -> Color {
    Color::from_rgb_u8((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8)
}

/// The swatch index of a saved colour name; an unknown or missing name
/// shows as gray.
pub fn index_of(name: &str) -> i32 {
    COLORS.iter().position(|(id, ..)| *id == name).unwrap_or(0) as i32
}

/// The saved name of swatch `index`.
pub fn name_at(index: i32) -> Option<&'static str> {
    usize::try_from(index)
        .ok()
        .and_then(|i| COLORS.get(i))
        .map(|(id, ..)| *id)
}
