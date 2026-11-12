//! Compares a rendered image with a stored reference for visual regression.

use std::path::Path;

use image::{Rgb, RgbImage};

/// How far a render may drift from its reference and still pass.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tolerance {
    /// A pixel counts as different when any channel differs by more than this.
    pub channel: u8,
    /// The comparison passes with at most this many different pixels.
    pub pixels: usize,
}

impl Default for Tolerance {
    /// Absorbs anti-aliasing noise but no visible change.
    fn default() -> Self {
        Self {
            channel: 8,
            pixels: 0,
        }
    }
}

#[derive(Debug)]
pub struct Comparison {
    pub differing_pixels: usize,
    pub size_matches: bool,
    pub tolerance: Tolerance,
    /// The reference faded to light grey with every differing pixel in red.
    /// Pixels that exist in only one of the two images count as differing.
    pub diff: RgbImage,
}

impl Comparison {
    pub fn passed(&self) -> bool {
        self.size_matches && self.differing_pixels <= self.tolerance.pixels
    }
}

pub fn compare(actual: &RgbImage, reference: &RgbImage, tolerance: Tolerance) -> Comparison {
    let width = actual.width().max(reference.width());
    let height = actual.height().max(reference.height());
    let mut diff = RgbImage::new(width, height);
    let mut differing_pixels = 0;
    for (x, y, out) in diff.enumerate_pixels_mut() {
        let a = actual.get_pixel_checked(x, y);
        let r = reference.get_pixel_checked(x, y);
        let differs = match (a, r) {
            (Some(a), Some(r)) => {
                a.0.iter()
                    .zip(r.0)
                    .any(|(a, r)| a.abs_diff(r) > tolerance.channel)
            }
            _ => true,
        };
        *out = if differs {
            differing_pixels += 1;
            Rgb([255, 0, 0])
        } else {
            let [r, g, b] = r.map_or([255; 3], |p| p.0);
            let luma = (u32::from(r) * 299 + u32::from(g) * 587 + u32::from(b) * 114) / 1000;
            let faded = (192 + luma / 4) as u8;
            Rgb([faded; 3])
        };
    }
    Comparison {
        differing_pixels,
        size_matches: actual.dimensions() == reference.dimensions(),
        tolerance,
        diff,
    }
}

/// Compares `actual` with the PNG at `reference` and writes the diff image to
/// `diff_path` when they do not match.
pub fn check(
    actual: &RgbImage,
    reference: &Path,
    diff_path: &Path,
    tolerance: Tolerance,
) -> image::ImageResult<Comparison> {
    let reference = load_png(reference)?;
    let comparison = compare(actual, &reference, tolerance);
    if !comparison.passed() {
        save_png(&comparison.diff, diff_path)?;
    }
    Ok(comparison)
}

pub fn load_png(path: &Path) -> image::ImageResult<RgbImage> {
    Ok(image::open(path)?.into_rgb8())
}

pub fn save_png(image: &RgbImage, path: &Path) -> image::ImageResult<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(image::ImageError::IoError)?;
    }
    image.save_with_format(path, image::ImageFormat::Png)
}
