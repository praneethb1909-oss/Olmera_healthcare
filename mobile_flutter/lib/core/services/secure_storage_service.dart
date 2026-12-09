import 'dart:convert';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:local_auth/local_auth.dart';
import '../../models/user_session.dart';

class SecureStorageService {
  static const _tokenKey = 'olmera_auth_token_v1';
  static const _sessionMetaKey = 'olmera_session_meta_v1';
  static const _biometricKey = 'olmera_biometric_enabled_v1';

  final FlutterSecureStorage _storage;
  final LocalAuthentication _localAuth;

  SecureStorageService({
    FlutterSecureStorage? storage,
    LocalAuthentication? localAuth,
  })  : _storage = storage ??
            const FlutterSecureStorage(
              aOptions: AndroidOptions(),
              iOptions: IOSOptions(
                accessibility: KeychainAccessibility.first_unlock_this_device,
              ),
            ),
        _localAuth = localAuth ?? LocalAuthentication();

  Future<void> saveAuthToken(String token) async {
    await _storage.write(key: _tokenKey, value: token);
  }

  Future<String?> getAuthToken() async {
    return _storage.read(key: _tokenKey);
  }

  Future<void> saveSessionMeta(UserSession session) async {
    await _storage.write(
      key: _sessionMetaKey,
      value: jsonEncode(session.toJson()),
    );
  }

  Future<UserSession?> getSessionMeta() async {
    final raw = await _storage.read(key: _sessionMetaKey);
    if (raw == null || raw.isEmpty) return null;
    try {
      final map = jsonDecode(raw) as Map<String, dynamic>;
      return UserSession.fromJson(map);
    } catch (_) {
      return null;
    }
  }

  Future<void> clearAll() async {
    await Future.wait([
      _storage.delete(key: _tokenKey),
      _storage.delete(key: _sessionMetaKey),
    ]);
  }

  Future<void> setBiometricEnabled(bool enabled) async {
    await _storage.write(key: _biometricKey, value: enabled ? '1' : '0');
  }

  Future<bool> isBiometricEnabled() async {
    final v = await _storage.read(key: _biometricKey);
    return v == '1';
  }

  Future<({bool success, String? error})> promptBiometricUnlock() async {
    try {
      final canCheck = await _localAuth.canCheckBiometrics;
      final isSupported = await _localAuth.isDeviceSupported();
      if (!canCheck && !isSupported) {
        return (
          success: false,
          error: 'Biometric authentication is not configured on this device.'
        );
      }
      final ok = await _localAuth.authenticate(
        localizedReason: 'Unlock your Olmera Healthcare clinical session',
        biometricOnly: false,
      );
      return ok
          ? (success: true, error: null)
          : (success: false, error: 'Biometric verification cancelled or failed.');
    } catch (e) {
      return (success: false, error: 'Biometric check unavailable: $e');
    }
  }
}
