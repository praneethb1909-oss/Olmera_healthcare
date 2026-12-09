import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../features/ai_assistant/ai_assistant_screen.dart';
import '../features/authentication/auth_provider.dart';
import '../features/authentication/sign_in_screen.dart';
import '../features/doctor_dashboard/doctor_shell_screen.dart';
import '../features/hospital_management/admin_shell_screen.dart';
import '../features/medications/medications_screen.dart';
import '../features/notifications/notifications_screen.dart';
import '../features/patient_dashboard/patient_shell_screen.dart';
import '../features/profile/settings_screen.dart';
import '../models/user_session.dart';

final routerProvider = Provider<GoRouter>((ref) {
  final auth = ref.watch(authProvider);

  return GoRouter(
    initialLocation: '/sign-in',
    redirect: (context, state) {
      if (auth.isLoading) return null;
      final session = auth.session;
      final loggingIn = state.matchedLocation == '/sign-in';

      if (session == null) {
        return loggingIn ? null : '/sign-in';
      }

      if (loggingIn) {
        switch (session.role) {
          case UserRole.patient:
            return '/patient';
          case UserRole.doctor:
            return '/doctor';
          case UserRole.admin:
            return '/admin';
        }
      }
      return null;
    },
    routes: [
      GoRoute(
        path: '/sign-in',
        builder: (_, _) => const SignInScreen(),
      ),
      GoRoute(
        path: '/patient',
        builder: (_, _) => const PatientShellScreen(),
      ),
      GoRoute(
        path: '/doctor',
        builder: (_, _) => const DoctorShellScreen(),
      ),
      GoRoute(
        path: '/admin',
        builder: (_, _) => const AdminShellScreen(),
      ),
      GoRoute(
        path: '/medications',
        builder: (_, _) => const MedicationsScreen(),
      ),
      GoRoute(
        path: '/ai-assistant',
        builder: (_, _) => const AiAssistantScreen(),
      ),
      GoRoute(
        path: '/notifications',
        builder: (_, _) => const NotificationsScreen(),
      ),
      GoRoute(
        path: '/settings',
        builder: (_, _) => const SettingsScreen(),
      ),
    ],
    errorBuilder: (_, state) => Scaffold(
      body: Center(child: Text('Route not found: ${state.uri}')),
    ),
  );
});
