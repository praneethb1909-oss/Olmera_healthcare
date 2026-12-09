import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../widgets/olmera_primitives.dart';
import '../authentication/auth_provider.dart';

class SettingsScreen extends ConsumerWidget {
  const SettingsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final auth = ref.watch(authProvider);
    final notifier = ref.read(authProvider.notifier);

    return Scaffold(
      appBar: AppBar(title: const Text('Security & Preferences')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          OlmeraCard(
            child: Column(
              children: [
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Biometric App Lock'),
                  subtitle: const Text(
                    'Require Face ID / Fingerprint after 5 minutes of inactivity',
                  ),
                  value: auth.biometricEnabled,
                  onChanged: (v) => notifier.toggleBiometric(v),
                ),
                const Divider(),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Deep Fern Dark Mode'),
                  subtitle: const Text('Switch between Parchment and Dark Slate'),
                  value: auth.darkMode,
                  onChanged: (v) => notifier.toggleDarkMode(v),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          OlmeraButton(
            label: 'Sign Out',
            variant: OlmeraButtonVariant.danger,
            icon: Icons.logout,
            onPressed: () async {
              await notifier.signOut();
              if (context.mounted) Navigator.of(context).pop();
            },
          ),
        ],
      ),
    );
  }
}
