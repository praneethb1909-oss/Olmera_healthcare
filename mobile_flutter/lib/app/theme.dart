import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:material_ui/material_ui.dart';
import 'package:google_fonts/google_fonts.dart';

/// Olmera design tokens mirrored from `brand/BRAND.md` and `brand/tokens.css`.
class OlmeraColors {
  OlmeraColors._();

  // Light (Parchment) palette
  static const Color deepFern = Color(0xFF0C544D);
  static const Color deepFernDark = Color(0xFF0E4F4A);
  static const Color deepFernHover = Color(0xFF093F3A);
  static const Color signalCoral = Color(0xFFFF7A59);
  static const Color mist = Color(0xFFCFE3DD);
  static const Color parchment = Color(0xFFF6F2EA);
  static const Color surface = Color(0xFFFFFFFF);
  static const Color surfaceSubtle = Color(0xFFEFEAE0);
  static const Color ink = Color(0xFF10201E);
  static const Color muted = Color(0xFF4D5E5A);
  static const Color line = Color(0xFFE0D9CA);
  static const Color clinicalTeal = Color(0xFF2C7A73);
  static const Color terracotta = Color(0xFFC85C4B);
  static const Color warningAmber = Color(0xFFB45309);
  static const Color successGreen = Color(0xFF0F766E);

  // Dark (Deep Fern Slate) palette
  static const Color darkBg = Color(0xFF0E1F1D);
  static const Color darkSurface = Color(0xFF142B28);
  static const Color darkSurfaceSubtle = Color(0xFF1A3531);
  static const Color darkInk = Color(0xFFF2EFE8);
  static const Color darkMuted = Color(0xFFA7BBB6);
  static const Color darkLine = Color(0xFF264742);
  static const Color darkPrimary = Color(0xFF2D8A82);
}

class OlmeraRadii {
  OlmeraRadii._();
  static const double card = 18.0;
  static const double button = 12.0;
  static const double touchTargetMin = 48.0;
}

class OlmeraTheme {
  OlmeraTheme._();

  static ThemeData light() {
    const scheme = ColorScheme(
      brightness: Brightness.light,
      primary: OlmeraColors.deepFern,
      onPrimary: Colors.white,
      secondary: OlmeraColors.mist,
      onSecondary: OlmeraColors.ink,
      tertiary: OlmeraColors.signalCoral,
      onTertiary: OlmeraColors.ink,
      error: OlmeraColors.terracotta,
      onError: Colors.white,
      surface: OlmeraColors.surface,
      onSurface: OlmeraColors.ink,
      surfaceContainerHighest: OlmeraColors.surfaceSubtle,
      outline: OlmeraColors.line,
    );

    final baseText = GoogleFonts.instrumentSansTextTheme();
    final headlineFont = GoogleFonts.newsreader();

    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: OlmeraColors.parchment,
      dividerColor: OlmeraColors.line,
      textTheme: baseText.copyWith(
        displaySmall: headlineFont.copyWith(
          color: OlmeraColors.ink,
          fontWeight: FontWeight.w600,
        ),
        headlineMedium: headlineFont.copyWith(
          color: OlmeraColors.ink,
          fontWeight: FontWeight.w600,
        ),
        headlineSmall: headlineFont.copyWith(
          color: OlmeraColors.ink,
          fontWeight: FontWeight.w500,
        ),
        titleLarge: headlineFont.copyWith(
          color: OlmeraColors.ink,
          fontWeight: FontWeight.w600,
        ),
        titleMedium: baseText.titleMedium?.copyWith(
          color: OlmeraColors.ink,
          fontWeight: FontWeight.w600,
        ),
        bodyLarge: baseText.bodyLarge?.copyWith(color: OlmeraColors.ink),
        bodyMedium: baseText.bodyMedium?.copyWith(color: OlmeraColors.muted),
      ),
      appBarTheme: AppBarTheme(
        backgroundColor: OlmeraColors.parchment,
        foregroundColor: OlmeraColors.ink,
        elevation: 0,
        scrolledUnderElevation: 0,
        titleTextStyle: headlineFont.copyWith(
          color: OlmeraColors.ink,
          fontSize: 22,
          fontWeight: FontWeight.w600,
        ),
      ),
      cardTheme: CardThemeData(
        color: OlmeraColors.surface,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(OlmeraRadii.card),
          side: const BorderSide(color: OlmeraColors.line),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: OlmeraColors.deepFern,
          foregroundColor: Colors.white,
          minimumSize: const Size.fromHeight(OlmeraRadii.touchTargetMin),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(OlmeraRadii.button),
          ),
          textStyle: GoogleFonts.instrumentSans(
            fontSize: 16,
            fontWeight: FontWeight.w600,
          ),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: OlmeraColors.deepFern,
          minimumSize: const Size.fromHeight(OlmeraRadii.touchTargetMin),
          side: const BorderSide(color: OlmeraColors.line, width: 1.5),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(OlmeraRadii.button),
          ),
          textStyle: GoogleFonts.instrumentSans(
            fontSize: 15,
            fontWeight: FontWeight.w600,
          ),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: OlmeraColors.surface,
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(OlmeraRadii.button),
          borderSide: const BorderSide(color: OlmeraColors.line),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(OlmeraRadii.button),
          borderSide: const BorderSide(color: OlmeraColors.line),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(OlmeraRadii.button),
          borderSide: const BorderSide(color: OlmeraColors.deepFern, width: 1.8),
        ),
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: OlmeraColors.surface,
        indicatorColor: OlmeraColors.mist,
        labelTextStyle: WidgetStateProperty.all(
          GoogleFonts.instrumentSans(fontSize: 12, fontWeight: FontWeight.w600),
        ),
      ),
      cupertinoOverrideTheme: const CupertinoThemeData(
        primaryColor: OlmeraColors.deepFern,
        scaffoldBackgroundColor: OlmeraColors.parchment,
        barBackgroundColor: OlmeraColors.surface,
      ),
    );
  }

  static ThemeData dark() {
    const scheme = ColorScheme(
      brightness: Brightness.dark,
      primary: OlmeraColors.darkPrimary,
      onPrimary: Colors.white,
      secondary: OlmeraColors.darkSurfaceSubtle,
      onSecondary: OlmeraColors.darkInk,
      tertiary: OlmeraColors.signalCoral,
      onTertiary: OlmeraColors.ink,
      error: Color(0xFFE58570),
      onError: OlmeraColors.ink,
      surface: OlmeraColors.darkSurface,
      onSurface: OlmeraColors.darkInk,
      surfaceContainerHighest: OlmeraColors.darkSurfaceSubtle,
      outline: OlmeraColors.darkLine,
    );

    final baseText = GoogleFonts.instrumentSansTextTheme(ThemeData.dark().textTheme);
    final headlineFont = GoogleFonts.newsreader();

    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: OlmeraColors.darkBg,
      dividerColor: OlmeraColors.darkLine,
      textTheme: baseText.copyWith(
        displaySmall: headlineFont.copyWith(
          color: OlmeraColors.darkInk,
          fontWeight: FontWeight.w600,
        ),
        headlineMedium: headlineFont.copyWith(
          color: OlmeraColors.darkInk,
          fontWeight: FontWeight.w600,
        ),
        headlineSmall: headlineFont.copyWith(
          color: OlmeraColors.darkInk,
          fontWeight: FontWeight.w500,
        ),
        titleLarge: headlineFont.copyWith(
          color: OlmeraColors.darkInk,
          fontWeight: FontWeight.w600,
        ),
        bodyLarge: baseText.bodyLarge?.copyWith(color: OlmeraColors.darkInk),
        bodyMedium: baseText.bodyMedium?.copyWith(color: OlmeraColors.darkMuted),
      ),
      appBarTheme: AppBarTheme(
        backgroundColor: OlmeraColors.darkBg,
        foregroundColor: OlmeraColors.darkInk,
        elevation: 0,
        scrolledUnderElevation: 0,
        titleTextStyle: headlineFont.copyWith(
          color: OlmeraColors.darkInk,
          fontSize: 22,
          fontWeight: FontWeight.w600,
        ),
      ),
      cardTheme: CardThemeData(
        color: OlmeraColors.darkSurface,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(OlmeraRadii.card),
          side: const BorderSide(color: OlmeraColors.darkLine),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: OlmeraColors.darkPrimary,
          foregroundColor: Colors.white,
          minimumSize: const Size.fromHeight(OlmeraRadii.touchTargetMin),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(OlmeraRadii.button),
          ),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: OlmeraColors.darkSurface,
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(OlmeraRadii.button),
          borderSide: const BorderSide(color: OlmeraColors.darkLine),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(OlmeraRadii.button),
          borderSide: const BorderSide(color: OlmeraColors.darkLine),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(OlmeraRadii.button),
          borderSide: const BorderSide(color: OlmeraColors.darkPrimary, width: 1.8),
        ),
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: OlmeraColors.darkSurface,
        indicatorColor: OlmeraColors.darkSurfaceSubtle,
      ),
      cupertinoOverrideTheme: const CupertinoThemeData(
        brightness: Brightness.dark,
        primaryColor: OlmeraColors.darkPrimary,
        scaffoldBackgroundColor: OlmeraColors.darkBg,
        barBackgroundColor: OlmeraColors.darkSurface,
      ),
    );
  }
}
