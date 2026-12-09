import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/services/location_service.dart';
import '../../models/clinical_models.dart';
import '../../widgets/olmera_primitives.dart';
import '../authentication/auth_provider.dart';
import '../clinical_state_provider.dart';

class PatientProfileScreen extends ConsumerStatefulWidget {
  const PatientProfileScreen({super.key});

  @override
  ConsumerState<PatientProfileScreen> createState() =>
      _PatientProfileScreenState();
}

class _PatientProfileScreenState extends ConsumerState<PatientProfileScreen> {
  final _locationService = LocationService();
  double? _lat;
  double? _lng;
  bool _locating = false;

  Future<void> _detectGps() async {
    setState(() => _locating = true);
    final pos = await _locationService.getCurrentPosition();
    if (!mounted) return;
    setState(() {
      _locating = false;
      _lat = pos?.latitude;
      _lng = pos?.longitude;
    });
  }

  void _showAddFamilyDialog() {
    final nameCtrl = TextEditingController();
    final relCtrl = TextEditingController();
    final ageCtrl = TextEditingController();
    final bloodCtrl = TextEditingController(text: 'O+');

    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Add Family Health Profile'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: nameCtrl,
              decoration: const InputDecoration(labelText: 'Full Name'),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: relCtrl,
              decoration: const InputDecoration(labelText: 'Relation'),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: ageCtrl,
              keyboardType: TextInputType.number,
              decoration: const InputDecoration(labelText: 'Age'),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: bloodCtrl,
              decoration: const InputDecoration(labelText: 'Blood Group'),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Cancel'),
          ),
          ElevatedButton(
            onPressed: () {
              if (nameCtrl.text.trim().isEmpty) return;
              ref.read(clinicalStateProvider.notifier).addFamilyMember(
                    FamilyMember(
                      id: 'fam-${DateTime.now().millisecondsSinceEpoch}',
                      name: nameCtrl.text.trim(),
                      relation: relCtrl.text.trim().isEmpty
                          ? 'Family'
                          : relCtrl.text.trim(),
                      age: int.tryParse(ageCtrl.text.trim()) ?? 30,
                      bloodGroup: bloodCtrl.text.trim(),
                    ),
                  );
              Navigator.of(ctx).pop();
            },
            child: const Text('Add Profile'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(authProvider).session;
    final family = ref.watch(clinicalStateProvider).familyMembers;

    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Text('Digital Health Profile',
              style: Theme.of(context).textTheme.headlineMedium),
          const SizedBox(height: 12),
          OlmeraCard(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(session?.displayName ?? 'Olmera Patient',
                    style: Theme.of(context).textTheme.titleLarge),
                const SizedBox(height: 4),
                Text(session?.email ?? '',
                    style: Theme.of(context).textTheme.bodyMedium),
                Text('Phone: ${session?.phone ?? "+91"}',
                    style: Theme.of(context).textTheme.bodyMedium),
                const SizedBox(height: 12),
                OlmeraButton(
                  label: 'Security & Preferences',
                  variant: OlmeraButtonVariant.outline,
                  icon: Icons.security_outlined,
                  onPressed: () => context.push('/settings'),
                ),
              ],
            ),
          ),
          const SizedBox(height: 18),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text('Family Health Profiles',
                  style: Theme.of(context).textTheme.titleMedium),
              TextButton.icon(
                onPressed: _showAddFamilyDialog,
                icon: const Icon(Icons.add),
                label: const Text('Add'),
              ),
            ],
          ),
          ...family.map(
            (m) => Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: OlmeraCard(
                padding: const EdgeInsets.all(14),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(m.name,
                            style: Theme.of(context).textTheme.titleMedium),
                        Text('${m.relation} • ${m.age} yrs',
                            style: Theme.of(context).textTheme.bodyMedium),
                      ],
                    ),
                    Chip(label: Text(m.bloodGroup)),
                  ],
                ),
              ),
            ),
          ),
          const SizedBox(height: 18),
          Text('Nearby Olmera Clinics (GPS)',
              style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8),
          OlmeraButton(
            label: _locating ? 'Locating...' : 'Find Nearest Clinics',
            icon: Icons.my_location_outlined,
            variant: OlmeraButtonVariant.outline,
            loading: _locating,
            onPressed: _detectGps,
          ),
          const SizedBox(height: 10),
          ...LocationService.networkClinics.map((c) {
            final dist = (_lat != null && _lng != null)
                ? '${_locationService.distanceKm(_lat!, _lng!, c.latitude, c.longitude).toStringAsFixed(1)} km away'
                : c.address;
            return Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: OlmeraCard(
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(c.name,
                        style: Theme.of(context).textTheme.titleMedium),
                    const SizedBox(height: 2),
                    Text(dist, style: Theme.of(context).textTheme.bodyMedium),
                    Text('Emergency: ${c.emergencyPhone}',
                        style: Theme.of(context).textTheme.bodyMedium),
                  ],
                ),
              ),
            );
          }),
        ],
      ),
    );
  }
}
