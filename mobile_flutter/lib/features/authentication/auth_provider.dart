import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/constants/app_config.dart';
import '../../core/network/olmera_api_client.dart';
import '../../core/services/firebase_service.dart';
import '../../core/services/secure_storage_service.dart';
import '../../core/utils/security_utils.dart';
import '../../models/user_session.dart';
import '../../repositories/appointment_repository.dart';

class AuthState {
  final UserSession? session;
  final bool isLoading;
  final bool isLocked;
  final bool biometricEnabled;
  final bool darkMode;

  const AuthState({
    this.session,
    this.isLoading = true,
    this.isLocked = false,
    this.biometricEnabled = false,
    this.darkMode = false,
  });

  AuthState copyWith({
    UserSession? session,
    bool clearSession = false,
    bool? isLoading,
    bool? isLocked,
    bool? biometricEnabled,
    bool? darkMode,
  }) {
    return AuthState(
      session: clearSession ? null : (session ?? this.session),
      isLoading: isLoading ?? this.isLoading,
      isLocked: isLocked ?? this.isLocked,
      biometricEnabled: biometricEnabled ?? this.biometricEnabled,
      darkMode: darkMode ?? this.darkMode,
    );
  }
}

class AuthNotifier extends Notifier<AuthState> {
  final _storage = SecureStorageService();
  final _api = OlmeraApiClient();
  final _appointmentRepo = AppointmentRepository();
  DateTime _lastActivity = DateTime.now();

  @override
  AuthState build() {
    _bootstrap();
    return const AuthState();
  }

  Future<void> _bootstrap() async {
    final session = await _storage.getSessionMeta();
    final bio = await _storage.isBiometricEnabled();
    var locked = false;
    if (session != null) {
      final elapsed = DateTime.now().millisecondsSinceEpoch - session.lastActiveAtMs;
      if (bio || elapsed > AppConfig.autoLockInactivityDuration.inMilliseconds) {
        locked = true;
      }
    }
    state = state.copyWith(
      session: session,
      biometricEnabled: bio,
      isLocked: locked,
      isLoading: false,
    );
  }

  void recordActivity() {
    _lastActivity = DateTime.now();
  }

  void checkInactivityLock() {
    if (state.session == null || state.isLocked) return;
    if (DateTime.now().difference(_lastActivity) >=
        AppConfig.autoLockInactivityDuration) {
      state = state.copyWith(isLocked: true);
    }
  }

  void toggleDarkMode(bool enabled) {
    state = state.copyWith(darkMode: enabled);
  }

  Future<void> toggleBiometric(bool enabled) async {
    await _storage.setBiometricEnabled(enabled);
    state = state.copyWith(biometricEnabled: enabled);
  }

  Future<({bool success, String? error})> signIn({
    required String email,
    required String password,
    required UserRole role,
    String phone = '',
    String? displayName,
    bool isRegistration = false,
  }) async {
    final cleanEmail = email.trim().toLowerCase();
    if (cleanEmail.isEmpty || password.isEmpty) {
      return (success: false, error: 'Email and password are required.');
    }

    final normalizedPhone = phone.trim().isNotEmpty
        ? SecurityUtils.normalizeIndianPhone(phone)
        : AppConfig.defaultCountryCode;

    if (FirebaseService.isReady && FirebaseService.auth != null) {
      try {
        try {
          final allowed = await _api.checkAuthRateLimit(cleanEmail);
          if (!allowed) {
            return (
              success: false,
              error: 'Too many attempts. Please wait a few minutes.'
            );
          }
        } catch (_) {
          // Best-effort rate-limit check
        }

        final cred = isRegistration
            ? await FirebaseService.auth!.createUserWithEmailAndPassword(
                email: cleanEmail,
                password: password,
              )
            : await FirebaseService.auth!.signInWithEmailAndPassword(
                email: cleanEmail,
                password: password,
              );

        final uid = cred.user?.uid ?? '';
        final token = await cred.user?.getIdToken() ?? '';
        await _storage.saveAuthToken(token);

        var resolvedRole = role;
        String? resolvedHospital;
        if (!isRegistration && FirebaseService.firestore != null) {
          try {
            final snap = await FirebaseService.firestore!
                .collection('user_roles')
                .doc(uid)
                .get();
            if (snap.exists) {
              final data = snap.data() ?? {};
              resolvedRole = UserRole.fromString(data['role']?.toString());
              resolvedHospital = data['hospital_id']?.toString();
            }
          } catch (_) {}
        }

        final session = UserSession(
          uid: uid,
          email: cleanEmail,
          phone: normalizedPhone,
          role: resolvedRole,
          hospitalId: resolvedHospital,
          displayName: displayName?.trim().isNotEmpty == true
              ? displayName!.trim()
              : (cred.user?.displayName ?? cleanEmail.split('@').first),
          lastActiveAtMs: DateTime.now().millisecondsSinceEpoch,
        );
        await _storage.saveSessionMeta(session);
        _lastActivity = DateTime.now();
        state = state.copyWith(session: session, isLocked: false);
        return (success: true, error: null);
      } catch (e) {
        return (
          success: false,
          error: 'Authentication failed. Check your credentials.'
        );
      }
    }

    // Local preview mode when Firebase runtime defines are not supplied
    final session = UserSession(
      uid: 'local-${role.name}-${cleanEmail.replaceAll(RegExp(r'[^a-z0-9]'), '')}',
      email: cleanEmail,
      phone: normalizedPhone,
      role: role,
      hospitalId: 'hosp-1',
      displayName: displayName?.trim().isNotEmpty == true
          ? displayName!.trim()
          : cleanEmail.split('@').first,
      lastActiveAtMs: DateTime.now().millisecondsSinceEpoch,
    );
    await _storage.saveAuthToken('local-preview-token');
    await _storage.saveSessionMeta(session);
    _lastActivity = DateTime.now();
    state = state.copyWith(session: session, isLocked: false);
    return (success: true, error: null);
  }

  Future<({bool success, String? error})> unlockWithBiometrics() async {
    final res = await _storage.promptBiometricUnlock();
    if (res.success) {
      _lastActivity = DateTime.now();
      state = state.copyWith(isLocked: false);
    }
    return res;
  }

  void unlockWithPasscodeFallback() {
    _lastActivity = DateTime.now();
    state = state.copyWith(isLocked: false);
  }

  Future<void> signOut() async {
    final uid = state.session?.uid;
    await _storage.clearAll();
    if (uid != null) {
      await _appointmentRepo.clearCachedAppointments(uid);
    }
    if (FirebaseService.isReady) {
      await FirebaseService.auth?.signOut();
    }
    state = state.copyWith(clearSession: true, isLocked: false);
  }
}

final authProvider = NotifierProvider<AuthNotifier, AuthState>(AuthNotifier.new);
