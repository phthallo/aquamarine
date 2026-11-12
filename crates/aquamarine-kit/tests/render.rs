use std::path::{Path, PathBuf};

use aquamarine_kit::compare::{self, Tolerance};
use aquamarine_kit::render::{self, SMALL_TILE, State};
use image::Rgb;

fn reference_path() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/reference/kit-button-small-tile-default.png")
}

fn png_bytes(image: &image::RgbImage) -> Vec<u8> {
    let mut bytes = Vec::new();
    image
        .write_to(
            &mut std::io::Cursor::new(&mut bytes),
            image::ImageFormat::Png,
        )
        .unwrap();
    bytes
}

#[test]
fn rendering_is_deterministic() {
    let first = render::render("kit-button", State::Default, SMALL_TILE, 1.0).unwrap();
    let second = render::render("kit-button", State::Default, SMALL_TILE, 1.0).unwrap();
    assert_eq!(png_bytes(&first), png_bytes(&second));

    let exact = Tolerance {
        channel: 0,
        pixels: 0,
    };
    let stored = compare::load_png(&reference_path()).unwrap();
    let result = compare::compare(&first, &stored, exact);
    assert!(
        result.passed(),
        "{} pixels differ from the stored reference",
        result.differing_pixels
    );

    // The loading dots animate; the pinned clock must hold them on one frame.
    let loading = render::render("kit-button", State::Loading, SMALL_TILE, 1.5).unwrap();
    let again = render::render("kit-button", State::Loading, SMALL_TILE, 1.5).unwrap();
    assert_eq!(png_bytes(&loading), png_bytes(&again));
}

#[test]
fn every_state_changes_the_pixels() {
    let default = render::render("kit-button", State::Default, SMALL_TILE, 1.0).unwrap();
    for state in State::ALL.into_iter().filter(|s| *s != State::Default) {
        let image = render::render("kit-button", state, SMALL_TILE, 1.0).unwrap();
        let result = compare::compare(&image, &default, Tolerance::default());
        assert!(
            !result.passed(),
            "{} looks the same as default",
            state.name()
        );
    }
}

#[test]
fn compare_fails_on_a_changed_reference_and_passes_within_tolerance() {
    let reference = compare::load_png(&reference_path()).unwrap();
    let out = Path::new(env!("CARGO_TARGET_TMPDIR")).join("kit-compare");
    let diff_path = out.join("diff.png");
    let _ = std::fs::remove_file(&diff_path);

    let mut noisy = reference.clone();
    let p = noisy.get_pixel_mut(0, 0);
    p.0[0] = p.0[0].saturating_sub(Tolerance::default().channel);
    let within =
        compare::check(&noisy, &reference_path(), &diff_path, Tolerance::default()).unwrap();
    assert!(within.passed());
    assert!(!diff_path.exists(), "a passing comparison writes no diff");

    let mut changed = reference.clone();
    for x in 10..20 {
        for y in 30..35 {
            changed.put_pixel(x, y, Rgb([0, 128, 0]));
        }
    }
    let result = compare::check(
        &changed,
        &reference_path(),
        &diff_path,
        Tolerance::default(),
    )
    .unwrap();
    assert!(!result.passed());
    assert_eq!(result.differing_pixels, 50);
    let diff = compare::load_png(&diff_path).unwrap();
    assert_eq!(*diff.get_pixel(15, 32), Rgb([255, 0, 0]));
    assert_ne!(*diff.get_pixel(0, 0), Rgb([255, 0, 0]));

    let cropped = image::imageops::crop_imm(&reference, 0, 0, 399, 400).to_image();
    assert!(!compare::compare(&cropped, &reference, Tolerance::default()).passed());
}
