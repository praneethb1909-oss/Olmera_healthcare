import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../app/theme.dart';
import '../../models/clinical_models.dart';
import '../../widgets/olmera_primitives.dart';
import '../appointments/doctors_booking_screen.dart';
import '../appointments/patient_visits_screen.dart';
import '../authentication/auth_provider.dart';
import '../clinical_state_provider.dart';
import '../medical_records/medical_records_screen.dart';
import '../profile/patient_profile_screen.dart';

class PatientShellScreen extends ConsumerStatefulWidget {
  const PatientShellScreen({super.key});

  @override
  ConsumerState<PatientShellScreen> createState() => _PatientShellScreenState();
}

class _PatientShellScreenState extends ConsumerState<PatientShellScreen> {
  int _tabIndex = 0;

  @override
  Widget build(BuildContext context) {
    final pages = [
      _PatientHomeTab(onNavigateTab: (idx) => setState(() => _tabIndex = idx)),
      const DoctorsBookingScreen(),
      const PatientVisitsScreen(),
      const MedicalRecordsScreen(),
      const PatientProfileScreen(),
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
            icon: Icon(Icons.home_outlined),
            selectedIcon: Icon(Icons.home),
            label: 'Home',
          ),
          NavigationDestination(
            icon: Icon(Icons.search_outlined),
            selectedIcon: Icon(Icons.search),
            label: 'Doctors',
          ),
          NavigationDestination(
            icon: Icon(Icons.calendar_today_outlined),
            selectedIcon: Icon(Icons.calendar_today),
            label: 'Visits',
          ),
          NavigationDestination(
            icon: Icon(Icons.folder_open_outlined),
            selectedIcon: Icon(Icons.folder_open),
            label: 'Records',
          ),
          NavigationDestination(
            icon: Icon(Icons.person_outline),
            selectedIcon: Icon(Icons.person),
            label: 'Profile',
          ),
        ],
      ),
    );
  }
}

class _PatientHomeTab extends ConsumerWidget {
  final ValueChanged<int> onNavigateTab;

  const _PatientHomeTab({required this.onNavigateTab});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final auth = ref.watch(authProvider);
    final clinical = ref.watch(clinicalStateProvider);
    final nextVisit = clinical.appointments
        .where((a) => a.status == VisitStatus.upcoming)
        .firstOrNull;
    final textTheme = Theme.of(context).textTheme;

    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Row(
            children: [
              const OlmeraLogoMark(size: 28),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Welcome back', style: textTheme.bodyMedium),
                    Text(
                      auth.session?.displayName ?? 'Patient',
                      style: textTheme.headlineSmall,
                    ),
                  ],
                ),
              ),
              IconButton(
                onPressed: () => context.push('/notifications'),
                icon: const Icon(Icons.notifications_outlined),
                tooltip: 'Notifications',
              ),
              IconButton(
                onPressed: () => context.push('/settings'),
                icon: const Icon(Icons.settings_outlined),
                tooltip: 'Settings',
              ),
            ],
          ),
          const SizedBox(height: 12),
          const OlmeraEmergencyBanner(),
          const SizedBox(height: 16),
          if (nextVisit != null)
            OlmeraCard(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        'NEXT APPOINTMENT',
                        style: TextStyle(
                          color: Theme.of(context).colorScheme.primary,
                          fontWeight: FontWeight.w700,
                          fontSize: 12,
                        ),
                      ),
                      Text(
                        '${nextVisit.slotType.label} • ${nextVisit.durationMinutes} min',
                        style: textTheme.bodyMedium,
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Text(nextVisit.doctorName, style: textTheme.titleLarge),
                  const SizedBox(height: 4),
                  Text(
                    '${nextVisit.specialty} • ${nextVisit.date} at ${nextVisit.time}',
                    style: textTheme.bodyMedium,
                  ),
                  const SizedBox(height: 12),
                  OlmeraButton(
                    label: nextVisit.slotType == SlotType.telecalling
                        ? 'View Telecalling Visit'
                        : 'View Visit Details',
                    variant: OlmeraButtonVariant.accent,
                    icon: nextVisit.slotType == SlotType.telecalling
                        ? Icons.phone_in_talk_outlined
                        : Icons.local_hospital_outlined,
                    onPressed: () => onNavigateTab(2),
                  ),
                ],
              ),
            ),
          const SizedBox(height: 20),
          Text('Quick Actions', style: textTheme.titleMedium),
          const SizedBox(height: 10),
          GridView.count(
            crossAxisCount: 2,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            mainAxisSpacing: 10,
            crossAxisSpacing: 10,
            childAspectRatio: 1.55,
            children: [
              _QuickActionTile(
                icon: Icons.calendar_month_outlined,
                label: 'Book Visit',
                onTap: () => onNavigateTab(1),
              ),
              _QuickActionTile(
                icon: Icons.folder_shared_outlined,
                label: 'Medical Records',
                onTap: () => onNavigateTab(3),
              ),
              _QuickActionTile(
                icon: Icons.medication_outlined,
                label: 'Medications',
                onTap: () => context.push('/medications'),
              ),
              _QuickActionTile(
                icon: Icons.auto_awesome_outlined,
                label: 'AI Help Assistant',
                onTap: () => context.push('/ai-assistant'),
              ),
            ],
          ),
          const SizedBox(height: 20),
          OlmeraCard(
            borderColor: OlmeraColors.mist,
            child: Row(
              children: [
                Icon(Icons.family_restroom_outlined,
                    color: Theme.of(context).colorScheme.primary),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('Family Health Profiles',
                          style: textTheme.titleMedium),
                      Text(
                        '${clinical.familyMembers.length} linked family profiles',
                        style: textTheme.bodyMedium,
                      ),
                    ],
                  ),
                ),
                TextButton(
                  onPressed: () => onNavigateTab(4),
                  child: const Text('Manage'),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _QuickActionTile extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;

  const _QuickActionTile({
    required this.icon,
    required this.label,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(OlmeraRadii.card),
      child: OlmeraCard(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(icon, color: Theme.of(context).colorScheme.primary, size: 24),
            const SizedBox(height: 8),
            Text(label, style: Theme.of(context).textTheme.titleMedium),
          ],
        ),
      ),
    );
  }
}
