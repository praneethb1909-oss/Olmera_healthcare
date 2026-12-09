import 'dart:convert';
import 'package:http/http.dart' as http;
import '../constants/app_config.dart';
import '../errors/app_exception.dart';
import '../services/firebase_service.dart';
import '../services/secure_storage_service.dart';
import '../utils/security_utils.dart';

/// Client for Olmera Healthcare's existing Vercel serverless endpoints:
/// - POST /api/auth/rate-limit
/// - POST /api/payments/verify
/// - POST /api/llm
/// - POST /api/ai/summarize
/// - POST /api/telecalling/calls
class OlmeraApiClient {
  final http.Client _http;
  final SecureStorageService _secureStorage;

  OlmeraApiClient({
    http.Client? httpClient,
    SecureStorageService? secureStorage,
  })  : _http = httpClient ?? http.Client(),
        _secureStorage = secureStorage ?? SecureStorageService();

  Future<Map<String, String>> _buildHeaders() async {
    String? token;
    final user = FirebaseService.auth?.currentUser;
    if (user != null) {
      token = await user.getIdToken();
    }
    token ??= await _secureStorage.getAuthToken();
    return {
      'Content-Type': 'application/json',
      if (token != null && token.isNotEmpty) 'Authorization': 'Bearer $token',
    };
  }

  Future<Map<String, dynamic>> _postJson(
    String path,
    Map<String, dynamic> body,
  ) async {
    final base = AppConfig.apiBaseUrl.replaceAll(RegExp(r'/$'), '');
    final uri = SecurityUtils.assertPinnedApiUri('$base$path');
    final headers = await _buildHeaders();
    final res = await _http
        .post(uri, headers: headers, body: jsonEncode(body))
        .timeout(const Duration(seconds: 20));

    Map<String, dynamic>? decoded;
    try {
      decoded = jsonDecode(res.body) as Map<String, dynamic>?;
    } catch (_) {
      decoded = null;
    }

    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw AppException(
        decoded?['error']?.toString() ?? 'Request failed (${res.statusCode}).',
        statusCode: res.statusCode,
      );
    }
    return decoded ?? <String, dynamic>{};
  }

  Future<bool> checkAuthRateLimit(String identifier) async {
    try {
      await _postJson('/api/auth/rate-limit', {'identifier': identifier});
      return true;
    } on AppException catch (e) {
      if (e.statusCode == 429) return false;
      rethrow;
    }
  }

  Future<({bool valid, int totalDue, int platformFee, String? error})>
      verifyBookingPricing({
    required String serviceKey,
    required int claimedBaseAmount,
    String? couponCode,
  }) async {
    try {
      final data = await _postJson('/api/payments/verify', {
        'serviceKey': serviceKey,
        'claimedBaseAmount': claimedBaseAmount,
        if (couponCode != null && couponCode.isNotEmpty)
          'couponCode': couponCode,
      });
      return (
        valid: data['valid'] == true,
        totalDue: (data['totalDue'] as num?)?.toInt() ?? claimedBaseAmount,
        platformFee: (data['platformFee'] as num?)?.toInt() ?? 0,
        error: data['error']?.toString(),
      );
    } catch (e) {
      return (
        valid: false,
        totalDue: claimedBaseAmount,
        platformFee: 0,
        error: e.toString(),
      );
    }
  }

  Future<({bool success, String? summary, bool thinInput, String? error})>
      summarizePatientRecords(Map<String, dynamic> records) async {
    try {
      final data = await _postJson('/api/ai/summarize', {'records': records});
      return (
        success: true,
        summary: data['summary']?.toString() ?? '',
        thinInput: data['thinInput'] == true,
        error: null,
      );
    } catch (e) {
      return (
        success: false,
        summary: null,
        thinInput: false,
        error: e.toString(),
      );
    }
  }

  Future<({String? text, String? error})> askHelpAssistant(
    String prompt,
  ) async {
    try {
      final data = await _postJson('/api/llm', {
        'provider': 'nvidia',
        'prompt': prompt,
        'systemInstruction':
            'You are Olmera FAQ and navigation assistant. Answer only app navigation, scheduling, and general wellness FAQs. Never diagnose or prescribe.',
        'temperature': 0.2,
        'maxTokens': 300,
      });
      return (text: data['text']?.toString() ?? '', error: null);
    } catch (e) {
      return (text: null, error: e.toString());
    }
  }
}
