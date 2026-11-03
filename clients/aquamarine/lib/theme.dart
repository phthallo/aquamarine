import 'package:flutter/material.dart';

/// The web app's design tokens, keyed the same way as the account preferences.
const accents = {
  'blue': Color(0xFF2F5FD0),
  'teal': Color(0xFF0F7F82),
  'green': Color(0xFF2B7A45),
  'amber': Color(0xFFA35F07),
  'rose': Color(0xFFBF3A5A),
  'violet': Color(0xFF6243C9),
  'gray': Color(0xFF4E4E49),
};

const _light = _Tokens(
  bg: Color(0xFFFFFFFF),
  surface: Color(0xFFF4F4F2),
  surface2: Color(0xFFE9E9E6),
  line: Color(0xFFD9D9D5),
  ink: Color(0xFF1C1C1A),
  ink2: Color(0xFF5C5C57),
  ink3: Color(0xFF8A8A84),
  danger: Color(0xFFB4232C),
  ok: Color(0xFF1F7A4D),
  warn: Color(0xFF8A5A00),
);

const _dark = _Tokens(
  bg: Color(0xFF1B1A18),
  surface: Color(0xFF242320),
  surface2: Color(0xFF2E2D29),
  line: Color(0xFF3A3934),
  ink: Color(0xFFECEBE6),
  ink2: Color(0xFFB3B1A8),
  ink3: Color(0xFF807E75),
  danger: Color(0xFFF08A90),
  ok: Color(0xFF7CCF9C),
  warn: Color(0xFFE8B85A),
);

class _Tokens {
  const _Tokens({
    required this.bg,
    required this.surface,
    required this.surface2,
    required this.line,
    required this.ink,
    required this.ink2,
    required this.ink3,
    required this.danger,
    required this.ok,
    required this.warn,
  });
  final Color bg, surface, surface2, line, ink, ink2, ink3, danger, ok, warn;
}

/// Extra colours the Material scheme has no slot for.
class Tones extends ThemeExtension<Tones> {
  const Tones({required this.ink2, required this.ink3, required this.ok, required this.warn, required this.line});
  final Color ink2, ink3, ok, warn, line;

  @override
  Tones copyWith({Color? ink2, Color? ink3, Color? ok, Color? warn, Color? line}) =>
      Tones(ink2: ink2 ?? this.ink2, ink3: ink3 ?? this.ink3, ok: ok ?? this.ok, warn: warn ?? this.warn, line: line ?? this.line);

  @override
  Tones lerp(Tones? other, double t) => other == null
      ? this
      : Tones(
          ink2: Color.lerp(ink2, other.ink2, t)!,
          ink3: Color.lerp(ink3, other.ink3, t)!,
          ok: Color.lerp(ok, other.ok, t)!,
          warn: Color.lerp(warn, other.warn, t)!,
          line: Color.lerp(line, other.line, t)!,
        );
}

extension TonesOf on BuildContext {
  Tones get tones => Theme.of(this).extension<Tones>()!;
}

ThemeMode themeMode(String theme) => switch (theme) {
      'light' => ThemeMode.light,
      'dark' => ThemeMode.dark,
      _ => ThemeMode.system,
    };

String? _fontFamily(String font) => switch (font) {
      'serif' => 'serif',
      'mono' => 'monospace',
      _ => null,
    };

ThemeData buildTheme({required Brightness brightness, required String accent, required String font, required String density}) {
  final t = brightness == Brightness.dark ? _dark : _light;
  final accentColor = accents[accent] ?? accents['blue']!;
  final primary = brightness == Brightness.dark ? Color.lerp(accentColor, Colors.white, 0.35)! : accentColor;
  final scheme = ColorScheme(
    brightness: brightness,
    primary: primary,
    onPrimary: brightness == Brightness.dark ? t.bg : Colors.white,
    primaryContainer: Color.lerp(t.bg, accentColor, brightness == Brightness.dark ? 0.22 : 0.12)!,
    onPrimaryContainer: t.ink,
    secondary: t.ink2,
    onSecondary: t.bg,
    error: t.danger,
    onError: brightness == Brightness.dark ? t.bg : Colors.white,
    surface: t.bg,
    onSurface: t.ink,
    surfaceContainerLowest: t.bg,
    surfaceContainerLow: t.surface,
    surfaceContainer: t.surface,
    surfaceContainerHigh: t.surface2,
    surfaceContainerHighest: t.surface2,
    onSurfaceVariant: t.ink2,
    outline: t.line,
    outlineVariant: t.line,
  );
  final compact = density == 'compact';
  final shape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(6));
  return ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    scaffoldBackgroundColor: t.bg,
    fontFamily: _fontFamily(font),
    visualDensity: compact ? VisualDensity.compact : VisualDensity.standard,
    splashFactory: NoSplash.splashFactory,
    extensions: [Tones(ink2: t.ink2, ink3: t.ink3, ok: t.ok, warn: t.warn, line: t.line)],
    appBarTheme: AppBarTheme(
      backgroundColor: t.bg,
      foregroundColor: t.ink,
      elevation: 0,
      scrolledUnderElevation: 0,
      centerTitle: false,
      titleTextStyle: TextStyle(color: t.ink, fontSize: 20, fontWeight: FontWeight.w600, fontFamily: _fontFamily(font)),
    ),
    dividerTheme: DividerThemeData(color: t.line, thickness: 1, space: 1),
    cardTheme: CardThemeData(color: t.surface, elevation: 0, shape: shape, margin: EdgeInsets.zero),
    listTileTheme: ListTileThemeData(
      dense: compact,
      minVerticalPadding: compact ? 6 : 10,
      contentPadding: const EdgeInsets.symmetric(horizontal: 16),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(shape: shape, minimumSize: const Size(44, 44), textStyle: const TextStyle(fontWeight: FontWeight.w600)),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(shape: shape, minimumSize: const Size(44, 44), side: BorderSide(color: t.line), foregroundColor: t.ink),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(shape: shape, minimumSize: const Size(44, 44), foregroundColor: primary),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: t.bg,
      isDense: compact,
      contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: t.line)),
      enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: t.line)),
      focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: primary, width: 2)),
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: t.surface,
      indicatorColor: scheme.primaryContainer,
      height: compact ? 64 : 72,
      labelTextStyle: WidgetStatePropertyAll(TextStyle(fontSize: 12, color: t.ink, fontFamily: _fontFamily(font))),
    ),
    navigationRailTheme: NavigationRailThemeData(
      backgroundColor: t.surface,
      indicatorColor: scheme.primaryContainer,
      selectedLabelTextStyle: TextStyle(color: t.ink, fontWeight: FontWeight.w600, fontFamily: _fontFamily(font)),
      unselectedLabelTextStyle: TextStyle(color: t.ink2, fontFamily: _fontFamily(font)),
      selectedIconTheme: IconThemeData(color: t.ink),
      unselectedIconTheme: IconThemeData(color: t.ink2),
    ),
    snackBarTheme: SnackBarThemeData(behavior: SnackBarBehavior.floating, shape: shape, backgroundColor: t.ink, contentTextStyle: TextStyle(color: t.bg)),
    chipTheme: ChipThemeData(shape: shape, side: BorderSide(color: t.line), backgroundColor: t.surface, labelStyle: TextStyle(color: t.ink2, fontSize: 12)),
  );
}
