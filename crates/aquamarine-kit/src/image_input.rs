//! Shrinks an image picked in an `ImageInput`, as the web client's
//! `shrinkPhoto` does: drawn smaller and saved as JPEG until it fits.

use image::DynamicImage;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;

/// The longest side of a shrunk image, in pixels.
pub const MAX_SIDE: u32 = 1024;
/// The largest shrunk image, in bytes.
pub const MAX_BYTES: usize = 200 * 1024;

/// A picked image, shrunk.
pub struct Shrunk {
    /// The JPEG to store.
    pub jpeg: Vec<u8>,
    pub width: u32,
    pub height: u32,
    /// The same image for `ImageInput.preview`.
    pub preview: slint::Image,
}

/// Why a picked file could not be used.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShrinkError {
    /// Not a PNG or JPEG image, or a damaged one.
    Unreadable,
    /// Still over [`MAX_BYTES`] at the smallest size tried.
    TooLarge,
}

/// Shrinks the PNG or JPEG in `bytes` to at most [`MAX_SIDE`] pixels on its
/// longest side and [`MAX_BYTES`], trying smaller sizes and lower quality
/// until it fits.
pub fn shrink(bytes: &[u8]) -> Result<Shrunk, ShrinkError> {
    let picked = image::load_from_memory(bytes).map_err(|_| ShrinkError::Unreadable)?;
    let mut side = MAX_SIDE;
    let mut quality: u8 = 85;
    for _ in 0..6 {
        let longest = picked.width().max(picked.height()).max(1);
        let small = if longest > side {
            let scale = side as f32 / longest as f32;
            let w = ((picked.width() as f32 * scale).round() as u32).max(1);
            let h = ((picked.height() as f32 * scale).round() as u32).max(1);
            picked.resize_exact(w, h, FilterType::Triangle)
        } else {
            picked.clone()
        };
        let rgb = DynamicImage::ImageRgb8(small.to_rgb8());
        let mut jpeg = Vec::new();
        rgb.write_with_encoder(JpegEncoder::new_with_quality(&mut jpeg, quality))
            .map_err(|_| ShrinkError::Unreadable)?;
        if jpeg.len() <= MAX_BYTES {
            let rgb = rgb.into_rgb8();
            let (width, height) = rgb.dimensions();
            let buffer = slint::SharedPixelBuffer::<slint::Rgb8Pixel>::clone_from_slice(
                rgb.as_raw(),
                width,
                height,
            );
            return Ok(Shrunk {
                jpeg,
                width,
                height,
                preview: slint::Image::from_rgb8(buffer),
            });
        }
        side = (side as f32 * 0.75).round() as u32;
        quality = quality.saturating_sub(10).max(60);
    }
    Err(ShrinkError::TooLarge)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_large_photo_fits_the_side_and_byte_limits() {
        // Noise compresses badly, so the byte limit needs smaller sizes too.
        let mut seed: u32 = 0x9e37_79b9;
        let photo = image::RgbImage::from_fn(1800, 1200, |_, _| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            image::Rgb([seed as u8, (seed >> 8) as u8, (seed >> 16) as u8])
        });
        let mut png = Vec::new();
        DynamicImage::ImageRgb8(photo)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let shrunk = shrink(&png).unwrap();
        assert!(shrunk.width <= MAX_SIDE && shrunk.height <= MAX_SIDE);
        assert!(
            shrunk.jpeg.len() <= MAX_BYTES,
            "{} bytes",
            shrunk.jpeg.len()
        );
        assert!((shrunk.width as f32 / shrunk.height as f32 - 1.5).abs() < 0.01);
        assert_eq!(
            image::guess_format(&shrunk.jpeg).unwrap(),
            image::ImageFormat::Jpeg
        );
        assert_eq!(shrink(b"not an image").err(), Some(ShrinkError::Unreadable));
    }
}
