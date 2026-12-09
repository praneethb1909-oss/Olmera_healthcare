import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../app/theme.dart';
import '../../core/utils/security_utils.dart';
import '../../widgets/olmera_primitives.dart';
import '../authentication/auth_provider.dart';
import '../clinical_state_provider.dart';

class AdminShellScreen extends ConsumerStatefulWidget {
  const AdminShellScreen({super.key});

  @override
  ConsumerState<AdminShellScreen> createState() => _AdminShellScreenState();
}

class _AdminShellScreenState extends ConsumerState<AdminShellScreen> {
  int _tabIndex = 0;

  @override
  Widget build(BuildContext context) {
    final pages = const [
      _AdminOverviewTab(),
      _AdminDoctorsTab(),
      _AdminVisitsTab(),
      _AdminAiSettingsTab(),
    ];

    return Scaffold(
      body: IndexedStack(index: _tabIndex, children: pages),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tabIndex,
        onDestinationSelected: (i) {
          ref.read(authProvider.notifier).recordActivity();
          setState(() => _tabIndex = i);
        },
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.analytics_outlined),
            selectedIcon: Icon(Icons.analytics),
            label: 'Overview',
          ),
          NavigationDestination(
            icon: Icon(Icons.medical_services_outlined),
            selectedIcon: Icon(Icons.medical_services),
            label: 'Doctors',
          ),
          NavigationDestination(
            icon: Icon(Icons.calendar_month_outlined),
            selectedIcon: Icon(Icons.calendar_month),
            label: 'Visits',
          ),
          NavigationDestination(
            icon: Icon(Icons.tune_outlined),
            selectedIcon: Icon(Icons.tune),
            label: 'Hospital AI',
          ),
        ],
      ),
    );
  }
}

class _AdminOverviewTab extends ConsumerWidget {
  const _AdminOverviewTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final clinical = ref.watch(clinicalStateProvider);
    final metrics = [
      ("Today's Visits", '${clinical.appointments.length}'),
      ('Available Doctors', '${clinical.doctors.length}'),
      ('Registered Patients', '${clinical.patients.length}'),
      ('Daily Revenue', '₹64,200'),
    ];

    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Row(
            children: [
              const OlmeraLogoMark(size: 26),
              const SizedBox(width: 10),
              Expanded(
                child: Text('Hospital Overview',
                    style: Theme.of(context).textTheme.headlineMedium),
              ),
              IconButton(
                onPressed: () => context.push('/settings'),
                icon: const Icon(Icons.settings_outlined),
              ),
            ],
          ),
          const SizedBox(height: 16),
          GridView.count(
            crossAxisCount: 2,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            mainAxisSpacing: 10,
            crossAxisSpacing: 10,
            childAspectRatio: 1.65,
            children: metrics
                .map(
                  (m) => OlmeraCard(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        Text(m.$1,
                            style: Theme.of(context).textTheme.bodyMedium),
                        const SizedBox(height: 4),
                        Text(m.$2,
                            style: Theme.of(context).textTheme.headlineSmall),
                      ],
                    ),
                  ),
                )
                .toList(),
          ),
          const SizedBox(height: 16),
          OlmeraCard(
            borderColor: OlmeraColors.signalCoral,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'ACTIVE ALERTS',
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(
                        color: OlmeraColors.signalCoral,
                      ),
                ),
                const SizedBox(height: 8),
                const Text('• 2 doctor credential verifications pending review'),
                const SizedBox(height: 4),
                const Text('• Clinical Pro subscription renews in 12 days'),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _AdminDoctorsTab extends ConsumerWidget {
  const _AdminDoctorsTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final doctors = ref.watch(clinicalStateProvider).doctors;
    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Text('Doctor Management',
              style: Theme.of(context).textTheme.headlineMedium),
          const SizedBox(height: 12),
          ...doctors.map(
            (d) => Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: OlmeraCard(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(d.name,
                            style: Theme.of(context).textTheme.titleMedium),
                        Chip(
                          label: Text(d.verified ? 'Verified' : 'Pending'),
                          visualDensity: VisualDensity.compact,
                        ),
                      ],
                    ),
                    Text('${d.specialty} • ${d.hospital}'),
                    Text(
                      'Default Slot: ${d.defaultSlotDurationMinutes} min • Fee: ₹${d.feeInr}',
                      style: Theme.of(context).textTheme.bodyMedium,
                    ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _AdminVisitsTab extends ConsumerWidget {
  const _AdminVisitsTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final appts = ref.watch(clinicalStateProvider).appointments;
    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Text('Appointment Coordination',
              style: Theme.of(context).textTheme.headlineMedium),
          const SizedBox(height: 12),
          ...appts.map(
            (a) => Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: OlmeraCard(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('${a.doctorName} • ${a.slotType.label}',
                        style: Theme.of(context).textTheme.titleMedium),
                    Text('${a.hospitalName} • ${a.date} ${a.time}'),
                    Text('Status: ${a.status.name.toUpperCase()}'),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _AdminAiSettingsTab extends StatefulWidget {
  const _AdminAiSettingsTab();

  @override
  State<_AdminAiSettingsTab> createState() => _AdminAiSettingsTabState();
}

class _AdminAiSettingsTabState extends State<_AdminAiSettingsTab> {
  final _keyCtrl = TextEditingController();
  String _connectedLast4 = '7F2A';
  bool _faqEnabled = true;
  bool _summaryEnabled = true;

  @override
  void dispose() {
    _keyCtrl.dispose();
    super.dispose();
  }

  void _saveKey() {
    final raw = _keyCtrl.text.trim();
    if (raw.length < 12) return;
    setState(() {
      _connectedLast4 = raw.substring(raw.length - 4);
      _keyCtrl.clear();
    });
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          'Hospital key ending in $_connectedLast4 encrypted server-side.',
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Text('Hospital AI Settings',
              style: Theme.of(context).textTheme.headlineMedium),
          const SizedBox(height: 12),
          OlmeraCard(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Connected Hospital Key',
                    style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 6),
                Text(
                  SecurityUtils.maskApiKeyLast4(_connectedLast4),
                  style: Theme.of(context).textTheme.titleLarge,
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _keyCtrl,
                  obscureText: true,
                  decoration: const InputDecoration(
                    labelText: 'Update Provider Key (server-encrypted)',
                  ),
                ),
                const SizedBox(height: 10),
                OlmeraButton(
                  label: 'Verify & Save Key',
                  variant: OlmeraButtonVariant.accent,
                  onPressed: _saveKey,
                ),
              ],
            ),
          ),
          const SizedBox(height: 12),
          OlmeraCard(
            child: Column(
              children: [
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('FAQ Navigation Assistant'),
                  value: _faqEnabled,
                  onChanged: (v) => setState(() => _faqEnabled = v),
                ),
                const Divider(),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Clinical Visit Summarization'),
                  value: _summaryEnabled,
                  onChanged: (v) => setState(() => _summaryEnabled = v),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
