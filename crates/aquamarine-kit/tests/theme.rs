use aquamarine_kit::ButtonStage;
use aquamarine_kit::render::{self, DESKTOP, SMALL_TILE, State};
use aquamarine_kit::theme::{
    self, Accent, Density, Preferences, ResolvedTheme, SchemePreference, ThemeFile,
    schema::FontRole,
};
use i_slint_backend_testing::ElementHandle;
use image::{Rgb, RgbImage};
use slint::{Color, ComponentHandle as _};

fn hex(rgb: u32) -> Color {
    Color::from_rgb_u8((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8)
}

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
fn invalid_theme_files_are_refused_with_the_reason() {
    let header =
        r#""format": "aquamarine-theme", "version": 2, "id": "t", "name": "T", "scheme": "light""#;
    let with = |rest: &str| format!("{{{header}, {rest}}}");
    let cases = [
        (with(r#""colour": {}"#), "unknown field `colour`"),
        (with(r##""colors": {"light": {"bg": "#12345"}}"##), "bad colour \"#12345\""),
        (with(r#""colors": {"light": {"bg": "inkk"}}"#), "unknown token \"inkk\""),
        (
            with(r#""colors": {"light": {"bg": "mix(ink, bg, 120%)"}}"#),
            "120 is outside 0 to 100",
        ),
        (with(r#""global": {"radius": -2}"#), "outside 0 to 1000"),
        (
            with(r#""components": {"button": {"all": {"hover": {"effect": "glow"}}}}"#),
            "unknown variant `glow`",
        ),
        (
            with(r#""components": {"page-heading": {"prefix": ">>>>>"}}"#),
            "bad prefix",
        ),
        (
            r#"{"format": "vscode-theme", "version": 2, "id": "t", "name": "T", "scheme": "light"}"#.to_string(),
            "unknown variant `vscode-theme`",
        ),
        (
            r#"{"format": "aquamarine-theme", "version": 1, "id": "t", "name": "T", "scheme": "light"}"#.to_string(),
            "theme importer",
        ),
        (
            r#"{"format": "aquamarine-theme", "version": 2, "id": "Bad Id", "name": "T", "scheme": "light"}"#.to_string(),
            "bad id",
        ),
        (":root { --bg: #fff }".to_string(), "expected value"),
    ];
    for (json, reason) in cases {
        let message = theme::parse(&json).unwrap_err().to_string();
        assert!(
            message.contains(reason),
            "{json}\ngave {message:?}, not {reason:?}"
        );
        assert!(
            message.contains("line 1 column"),
            "{message:?} has no position"
        );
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
        pixel(&image, 262, 140),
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

#[test]
fn preferences_combine_with_a_theme_as_the_web_client_does() {
    let default = theme::default_theme();
    let teal = Preferences {
        accent: Accent::Teal,
        ..Preferences::default()
    };
    let look = light(&default, teal);
    assert_eq!(look.main.palette.accent, hex(0x0f7f82));
    assert_eq!(look.main.palette.accent_soft, hex(0xdff2f2));

    // A theme's own accent wins over the accent preference.
    let (spotify, prefs) = chosen("spotify");
    let look = theme::resolve(
        &spotify,
        &Preferences {
            accent: Accent::Teal,
            ..prefs
        },
        false,
    );
    assert_eq!(look.main.palette.accent, hex(0x1db954));

    // Choosing a theme takes its scheme and resets the accent only.
    let before = Preferences {
        scheme: SchemePreference::Light,
        accent: Accent::Rose,
        font: FontRole::Serif,
        density: Density::Compact,
        ..Preferences::default()
    };
    let after = before.with_theme(&spotify);
    assert_eq!(after.scheme, SchemePreference::Dark);
    assert_eq!(after.accent, Accent::Blue);
    assert_eq!(
        (after.font, after.density),
        (FontRole::Serif, Density::Compact)
    );

    // The system scheme follows the OS; the stock dark link is the accent
    // mixed halfway with white.
    let look = theme::resolve(&default, &Preferences::default(), true);
    assert_eq!(look.main.palette.bg, hex(0x1b1a18));
    assert_eq!(look.main.palette.link, hex(0x97afe8));

    // A light theme's colours do not apply in the dark scheme.
    let (paper, _) = chosen("paper");
    let dark = Preferences {
        scheme: SchemePreference::Dark,
        ..Preferences::default()
    };
    assert_eq!(
        theme::resolve(&paper, &dark, false).main.palette.bg,
        hex(0x1b1a18)
    );

    // A theme's own accent, line and ink-2 derive the tokens that follow
    // them: accent-soft is 18% accent over bg, line-strong 60% line over ink.
    let look = light(&paper, Preferences::default().with_theme(&paper));
    let p = &look.main.palette;
    assert_eq!(p.accent_soft, hex(0xe6d4c1));
    assert_eq!((p.link, p.focus), (hex(0x9a4f1f), hex(0x9a4f1f)));
    assert_eq!(p.line_strong, hex(0x938873));

    let compact = Preferences {
        density: Density::Compact,
        ..Preferences::default()
    };
    let look = light(&default, compact);
    assert_eq!((look.space, look.row), (6.0, 32.0));

    // TUI fixes the font to monospace whatever the preference says.
    let (tui, prefs) = chosen("tui");
    let look = theme::resolve(
        &tui,
        &Preferences {
            font: FontRole::Serif,
            ..prefs
        },
        false,
    );
    assert_eq!(look.font.first().map(String::as_str), Some("ui-monospace"));
}
