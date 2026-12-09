import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../features/authentication/auth_provider.dart';
import '../widgets/olmera_primitives.dart';
import 'routes.dart';
import 'theme.dart';

class OlmeraApp extends ConsumerStatefulWidget {
  const OlmeraApp({super.key});

  @override
  ConsumerState<OlmeraApp> createState() => _OlmeraAppState();
}

class _OlmeraAppState extends ConsumerState<OlmeraApp>
    with WidgetsBindingObserver {
  DateTime? _backgroundedAt;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.inactive) {
      _backgroundedAt = DateTime.now();
    } else if (state == AppLifecycleState.resumed && _backgroundedAt != null) {
      final elapsed = DateTime.now().difference(_backgroundedAt!);
      _backgroundedAt = null;
      if (elapsed.inMinutes >= 5) {
        ref.read(authProvider.notifier).checkInactivityLock();
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final auth = ref.watch(authProvider);
    final router = ref.watch(routerProvider);

    return MaterialApp.router(
      title: 'Olmera Healthcare',
      debugShowCheckedModeBanner: false,
      theme: OlmeraTheme.light(),
      darkTheme: OlmeraTheme.dark(),
      themeMode: auth.darkMode ? ThemeMode.dark : ThemeMode.light,
      routerConfig: router,
      builder: (context, child) {
        if (auth.isLoading) {
          return const Scaffold(
            body: Center(child: CircularProgressIndicator()),
          );
        }
        if (auth.session != null && auth.isLocked) {
          return _BiometricLockScreen();
        }
        return child ?? const SizedBox.shrink();
      },
    );
  }
}

class _BiometricLockScreen extends ConsumerWidget {
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              const OlmeraLogoMark(size: 48),
              const SizedBox(height: 16),
              Text(
                'Session Locked',
                style: Theme.of(context).textTheme.headlineMedium,
              ),
              const SizedBox(height: 8),
              Text(
                'Unlock with biometrics or passcode to resume your Olmera session.',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.bodyMedium,
              ),
              const SizedBox(height: 24),
              OlmeraButton(
                label: 'Unlock with Biometrics',
                variant: OlmeraButtonVariant.accent,
                icon: Icons.fingerprint,
                onPressed: () =>
                    ref.read(authProvider.notifier).unlockWithBiometrics(),
              ),
              const SizedBox(height: 12),
              OlmeraButton(
                label: 'Continue with Passcode',
                variant: OlmeraButtonVariant.outline,
                onPressed: () =>
                    ref.read(authProvider.notifier).unlockWithPasscodeFallback(),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
