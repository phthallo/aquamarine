//! The small picture kept with a saved page. The file is a stranger's: its
//! size in pixels is read and limited before it is decoded, and only pixels
//! drawn again as a JPEG are answered.
use std::io::Cursor;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, ImageReader, Limits, Rgb, RgbImage};

use crate::routes::ai::web_fetch;

/// A photo of 5000 x 3200.
const MAX_PIXELS: u64 = 16_000_000;
/// The longer side of the picture answered.
const SIDE: u32 = 400;
const QUALITY: u8 = 75;

/// The picture at `url`, an address a page gave, as a `data:` URL of a small
/// JPEG. `None` when it can't be fetched or read. Blocks on DNS and HTTP.
pub(super) fn small(url: &str) -> Option<String> {
    let jpeg = small_jpeg(&web_fetch::picture(url)?)?;
    Some(format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg)))
}

/// The image file `bytes`, or `None` when it can't be read or has more than
/// `max_pixels`, which is checked before it is decoded.
pub(crate) fn decoded(bytes: &[u8], max_pixels: u64) -> Option<DynamicImage> {
    let reader = || {
        ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .ok()
    };
    let (width, height) = reader()?.into_dimensions().ok()?;
    if u64::from(width) * u64::from(height) > max_pixels {
        return None;
    }
    let mut decoder = reader()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(width);
    limits.max_image_height = Some(height);
    decoder.limits(limits);
    decoder.decode().ok()
}

fn small_jpeg(bytes: &[u8]) -> Option<Vec<u8>> {
    let picture = decoded(bytes, MAX_PIXELS)?;
    let picture = if picture.width() > SIDE || picture.height() > SIDE {
        picture.thumbnail(SIDE, SIDE)
    } else {
        picture
    };
    let picture = picture.to_rgba8();
    // A JPEG has no transparency, so what shows through is white.
    let flat = RgbImage::from_fn(picture.width(), picture.height(), |x, y| {
        let [red, green, blue, alpha] = picture.get_pixel(x, y).0;
        let over = |c: u8| {
            let alpha = u32::from(alpha);
            let mixed = (u32::from(c) * alpha + 255 * (255 - alpha)) / 255;
            u8::try_from(mixed).unwrap_or(u8::MAX)
        };
        Rgb([over(red), over(green), over(blue)])
    });
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, QUALITY)
        .encode_image(&flat)
        .ok()?;
    Some(jpeg)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgba, RgbaImage};

    fn png(width: u32, height: u32, pixel: [u8; 4]) -> Vec<u8> {
        let mut out = Vec::new();
        RgbaImage::from_pixel(width, height, Rgba(pixel))
            .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .unwrap();
        out
    }

    #[test]
    fn a_picture_is_made_small_and_what_is_transparent_is_white() {
        let cases = [
            ((1200, 600), [0, 0, 0, 0], (400, 200), 255),
            ((40, 80), [0, 0, 0, 255], (40, 80), 0),
        ];
        for ((width, height), pixel, size, shade) in cases {
            let jpeg = small_jpeg(&png(width, height, pixel)).unwrap();
            assert_eq!(image::guess_format(&jpeg).unwrap(), ImageFormat::Jpeg);
            let got = decoded(&jpeg, MAX_PIXELS).unwrap().to_rgb8();
            assert_eq!(got.dimensions(), size);
            assert!(got.get_pixel(5, 5).0.iter().all(|c| c.abs_diff(shade) < 4));
        }
    }

    #[test]
    fn a_file_that_claims_too_many_pixels_or_is_no_picture_is_left() {
        // The size a PNG states is in its first chunk, with a checksum that
        // is only read when the file is decoded.
        let mut huge = png(8, 8, [1, 2, 3, 255]);
        huge[16..20].copy_from_slice(&60_000u32.to_be_bytes());
        huge[20..24].copy_from_slice(&60_000u32.to_be_bytes());
        for bytes in [&huge[..], b"<svg xmlns='http://www.w3.org/2000/svg'/>", b""] {
            assert!(small_jpeg(bytes).is_none());
        }
        assert!(decoded(&png(8, 8, [1, 2, 3, 255]), 63).is_none());
    }
}
