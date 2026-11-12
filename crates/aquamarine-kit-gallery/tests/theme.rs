use aquamarine_kit::theme::{
    self, Accent, Preferences, ResolvedTheme, SchemePreference, ThemeFile,
};
use aquamarine_kit_gallery::ButtonStage;
use aquamarine_kit_gallery::render::{self, DESKTOP, SMALL_TILE, State};
use i_slint_backend_testing::ElementHandle;
use image::{Rgb, RgbImage};
use slint::ComponentHandle as _;

fn pixel(image: &RgbImage, x: u32, y: u32) -> u32 {
    let Rgb([r, g, b]) = *image.get_pixel(x, y);
    u32::from_be_bytes([0, r, g, b])
}

fn stock(id: &str) -> ThemeFile {
    theme::preset(id).unwrap().unwrap()
}

fn chosen(id: &str) -> (ThemeFile, Preferences) {
    let file = stock(id);
    let prefs = Preferences::default().with_theme(&file);
    (file, prefs)
}

fn light(file: &ThemeFile, prefs: Preferences) -> ResolvedTheme {
    theme::resolve(file, &prefs, false)
}

#[test]
fn every_stock_theme_parses_resolves_and_renders() {
    let ids: Vec<_> = theme::preset_ids().collect();
    assert_eq!(ids.len(), 34, "one file per web client preset");
    for id in ids {
        let file = stock(id);
        assert_eq!(file.id.as_str(), id, "themes/{id}.json names another id");
        for system_dark in [false, true] {
            let prefs = Preferences {
                scheme: SchemePreference::System,
                ..Preferences::default()
            };
            let look = theme::resolve(&file, &prefs, system_dark);
            render::render_with("theme-preview", State::Default, SMALL_TILE, 1.0, &look)
                .unwrap_or_else(|e| panic!("{id}: {e}"));
        }
    }
}

#[test]
fn region_overrides_apply_only_inside_their_region() {
    let file = theme::parse(
        r##"{
          "format": "aquamarine-theme", "version": 2, "id": "t", "name": "T", "scheme": "light",
          "regions": {
            "sidebar": {
              "palette": { "bg": "#000000", "ink": "#ffffff", "ink-2": "#cccccc" },
              "background": { "style": "solid", "color": "surface-2" },
              "accent": "#ff0000"
            }
          }
        }"##,
    )
    .unwrap();
    let look = light(&file, Preferences::default());
    let image = render::render_with("theme-preview", State::Default, DESKTOP, 1.0, &look).unwrap();

    assert_eq!(pixel(&image, 150, 500), 0x000000, "sidebar background");
    assert_eq!(pixel(&image, 20, 50), 0xff0000, "sidebar primary button");
    assert_eq!(
        pixel(&image, 900, 600),
        0xffffff,
        "main area keeps the stock bg"
    );
    assert_eq!(
        pixel(&image, 262, 196),
        0x2f5fd0,
        "main primary button keeps the accent"
    );
    assert_eq!(
        pixel(&image, 1000, 790),
        0xe9e9e6,
        "status bar keeps the stock surface-2"
    );
}

#[test]
fn switching_theme_redraws_the_same_instance() {
    let first = light(&theme::default_theme(), Preferences::default());
    let stage = render::live(|| {
        let stage = ButtonStage::new()?;
        theme::apply(&stage, &first);
        stage.show()?;
        Ok(stage)
    })
    .unwrap();
    let before = stage.render(State::Default, SMALL_TILE, 1.0).unwrap();
    // In the primary button's padding, before its label.
    let button = ElementHandle::find_by_accessible_label(&stage.component, "Add task")
        .next()
        .unwrap();
    let (at, size) = (button.absolute_position(), button.size());
    let (x, y) = ((at.x + 6.0) as u32, (at.y + size.height / 2.0) as u32);
    assert_eq!(pixel(&before, x, y), 0x2f5fd0);
    assert_eq!(pixel(&before, 10, 10), 0xffffff);

    let (spotify, prefs) = chosen("spotify");
    theme::apply(&stage.component, &theme::resolve(&spotify, &prefs, false));
    let after = stage.render(State::Default, SMALL_TILE, 1.0).unwrap();
    assert_eq!(pixel(&after, x, y), 0x1db954, "button takes the new accent");
    assert_eq!(pixel(&after, 10, 10), 0x121212, "window takes the new bg");

    let teal = Preferences {
        accent: Accent::Teal,
        ..Preferences::default()
    };
    theme::apply(&stage.component, &light(&theme::default_theme(), teal));
    let again = stage.render(State::Default, SMALL_TILE, 1.0).unwrap();
    assert_eq!(pixel(&again, x, y), 0x0f7f82);
}
