use aquamarine_kit::theme::{
    self, Accent, Density, Preferences, ResolvedTheme, SchemePreference, ThemeFile,
    schema::FontRole,
};
use slint::Color;

fn hex(rgb: u32) -> Color {
    Color::from_rgb_u8((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8)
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
