/// Olmera Healthcare Mobile Environment Configuration.
///
/// All keys and environment values are supplied at build/run time via
/// `--dart-define` or `--dart-define-from-file=.env.json`.
/// Never hardcode API keys, secrets, or tokens in Dart source code.
class AppConfig {
  AppConfig._();

  static const String appName = 'Olmera Healthcare';
  static const String tagline = 'Care, quietly connected.';

  static const String apiBaseUrl = String.fromEnvironment(
    'OLMERA_API_BASE_URL',
    defaultValue: 'https://www.olmerahealthcare.com',
  );

  static const String pinnedHostsRaw = String.fromEnvironment(
    'OLMERA_PINNED_API_HOSTS',
    defaultValue:
        'olmerahealthcare.com,www.olmerahealthcare.com,olmera.health,www.olmera.health',
  );

  static Set<String> get pinnedApiHosts => pinnedHostsRaw
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .where((h) => h.isNotEmpty)
      .toSet();

  // Firebase public client configuration (supplied via --dart-define)
  static const String firebaseApiKey =
      String.fromEnvironment('FIREBASE_API_KEY', defaultValue: '');
  static const String firebaseAuthDomain =
      String.fromEnvironment('FIREBASE_AUTH_DOMAIN', defaultValue: '');
  static const String firebaseProjectId =
      String.fromEnvironment('FIREBASE_PROJECT_ID', defaultValue: '');
  static const String firebaseStorageBucket =
      String.fromEnvironment('FIREBASE_STORAGE_BUCKET', defaultValue: '');
  static const String firebaseMessagingSenderId =
      String.fromEnvironment('FIREBASE_MESSAGING_SENDER_ID', defaultValue: '');
  static const String firebaseAppId =
      String.fromEnvironment('FIREBASE_APP_ID', defaultValue: '');

  static bool get isFirebaseConfigured =>
      firebaseApiKey.isNotEmpty &&
      firebaseProjectId.isNotEmpty &&
      firebaseAppId.isNotEmpty &&
      !firebaseApiKey.contains('placeholder') &&
      !firebaseApiKey.contains('your_');

  /// Inactivity timeout before locking clinical session (5 minutes).
  static const Duration autoLockInactivityDuration = Duration(minutes: 5);

  /// Default India country code for all phone inputs.
  static const String defaultCountryCode = '+91';
}
