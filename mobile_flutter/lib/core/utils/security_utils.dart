import '../constants/app_config.dart';
import '../errors/app_exception.dart';

/// Security, masking, and Indian phone number utilities.
class SecurityUtils {
  SecurityUtils._();

  /// Masks an API key so only the last 4 characters are displayed.
  static String maskApiKeyLast4(String key) {
    final trimmed = key.trim();
    if (trimmed.isEmpty) return 'Not configured';
    if (trimmed.length <= 4) return '••••$trimmed';
    return '••••••••••••${trimmed.substring(trimmed.length - 4)}';
  }

  /// Ensures outbound API requests use HTTPS and an Olmera pinned host.
  static Uri assertPinnedApiUri(String rawUrl) {
    final uri = Uri.tryParse(rawUrl);
    if (uri == null || uri.scheme.toLowerCase() != 'https') {
      throw const NetworkPinningException(
        'Blocked non-HTTPS API request.',
      );
    }
    final host = uri.host.toLowerCase();
    if (!AppConfig.pinnedApiHosts.contains(host)) {
      throw NetworkPinningException(
        'Blocked unpinned API host: $host',
      );
    }
    return uri;
  }

  /// Normalizes any Indian phone number input to `+91XXXXXXXXXX`.
  static String normalizeIndianPhone(String input) {
    var digits = input.replaceAll(RegExp(r'\D'), '');
    if (digits.startsWith('91') && digits.length > 10) {
      digits = digits.substring(2);
    } else if (digits.startsWith('0') && digits.length > 10) {
      digits = digits.substring(1);
    }
    if (digits.length > 10) {
      digits = digits.substring(digits.length - 10);
    }
    return '${AppConfig.defaultCountryCode}$digits';
  }

  /// Returns true if the normalized number is a valid 10-digit Indian mobile number.
  static bool isValidIndianMobile(String input) {
    final normalized = normalizeIndianPhone(input);
    return RegExp(r'^\+91[6-9]\d{9}$').hasMatch(normalized);
  }
}
