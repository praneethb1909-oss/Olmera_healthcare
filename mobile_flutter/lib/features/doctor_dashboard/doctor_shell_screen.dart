import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../app/theme.dart';
import '../../core/network/olmera_api_client.dart';
import '../../models/clinical_models.dart';
import '../../widgets/olmera_primitives.dart';
import '../authentication/auth_provider.dart';
import '../clinical_state_provider.dart';

class DoctorShellScreen extends ConsumerStatefulWidget {
  const DoctorShellScreen({super.key});

  @override
  ConsumerState<DoctorShellScreen> createState() => _DoctorShellScreenState();
}

class _DoctorShellScreenState extends ConsumerState<DoctorShellScreen> {
  int _tabIndex = 0;

  @override
  Widget build(BuildContext context) {
    final pages = const [
      _DoctorScheduleTab(),
      _DoctorPatientsTab(),
      _DoctorPrescriptionsTab(),
      _DoctorProfileTab(),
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
            icon: Icon(Icons.today_outlined),
            selectedIcon: Icon(Icons.today),
            label: 'Schedule',
          ),
          NavigationDestination(
            icon: Icon(Icons.people_outline),
            selectedIcon: Icon(Icons.people),
            label: 'Patients',
          ),
          NavigationDestination(
            icon: Icon(Icons.medication_outlined),
            selectedIcon: Icon(Icons.medication),
            label: 'Prescribe',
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

class _DoctorScheduleTab extends ConsumerWidget {
  const _DoctorScheduleTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final clinical = ref.watch(clinicalStateProvider);
    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Row(
            children: [
              const OlmeraLogoMark(size: 26),
              const SizedBox(width: 10),
              Expanded(
                child: Text('Doctor Schedule',
                    style: Theme.of(context).textTheme.headlineMedium),
              ),
              IconButton(
                onPressed: () => context.push('/settings'),
                icon: const Icon(Icons.settings_outlined),
              ),
            ],
          ),
          const SizedBox(height: 12),
          OlmeraCard(
            child: SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('Accepting Appointments'),
              subtitle: Text(
                clinical.acceptingAppointments
                    ? 'Visible for new in-hospital & telecalling bookings'
                    : 'Paused for new bookings',
              ),
              value: clinical.acceptingAppointments,
              onChanged: (v) => ref
                  .read(clinicalStateProvider.notifier)
                  .setAcceptingAppointments(v),
            ),
          ),
          const SizedBox(height: 16),
          Text("Today's Consultations",
              style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8),
          ...clinical.appointments.map(
            (a) => Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: OlmeraCard(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(
                          '${a.time} • ${a.slotType.label} (${a.durationMinutes}m)',
                          style: TextStyle(
                            color: Theme.of(context).colorScheme.primary,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        Text(a.status.name.toUpperCase()),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(a.hospitalName,
                        style: Theme.of(context).textTheme.bodyMedium),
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

class _DoctorPatientsTab extends ConsumerStatefulWidget {
  const _DoctorPatientsTab();

  @override
  ConsumerState<_DoctorPatientsTab> createState() => _DoctorPatientsTabState();
}

class _DoctorPatientsTabState extends ConsumerState<_DoctorPatientsTab> {
  final _api = OlmeraApiClient();
  int _selectedIdx = 0;
  bool _loadingSummary = false;
  String? _summary;
  String? _summaryErr;

  Future<void> _summarize(PatientSummaryItem patient) async {
    setState(() {
      _loadingSummary = true;
      _summary = null;
      _summaryErr = null;
    });
    final res = await _api.summarizePatientRecords({
      'patientId': patient.id,
      'intake': {
        'age': patient.age,
        'sex': patient.sex,
        'chiefComplaint': patient.chiefComplaint,
      },
      'pastVisits': patient.history.map((h) => {'date': 'Recent', 'notes': h}).toList(),
      'prescriptions': patient.medications.map((m) => {'name': m}).toList(),
      'allergies': patient.allergies,
    });
    if (!mounted) return;
    setState(() {
      _loadingSummary = false;
      _summary = res.summary;
      _summaryErr = res.error;
    });
  }

  @override
  Widget build(BuildContext context) {
    final patients = ref.watch(clinicalStateProvider).patients;
    final p = patients[_selectedIdx.clamp(0, patients.length - 1)];

    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Text('Patient Clinical Records',
              style: Theme.of(context).textTheme.headlineMedium),
          const SizedBox(height: 12),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: List.generate(patients.length, (i) {
                return Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: ChoiceChip(
                    label: Text('${patients[i].name} (${patients[i].age})'),
                    selected: _selectedIdx == i,
                    onSelected: (_) => setState(() {
                      _selectedIdx = i;
                      _summary = null;
                      _summaryErr = null;
                    }),
                  ),
                );
              }),
            ),
          ),
          const SizedBox(height: 14),
          OlmeraCard(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('${p.name} • ${p.age}y ${p.sex}',
                    style: Theme.of(context).textTheme.titleLarge),
                const SizedBox(height: 6),
                Text('Chief Complaint: ${p.chiefComplaint}',
                    style: Theme.of(context).textTheme.bodyLarge),
                const Divider(height: 20),
                Text('History: ${p.history.join(', ')}'),
                const SizedBox(height: 4),
                Text('Medications: ${p.medications.join(', ')}'),
                const SizedBox(height: 4),
                Text(
                  'Allergies: ${p.allergies.isEmpty ? "None reported" : p.allergies.join(", ")}',
                ),
                const SizedBox(height: 4),
                Text('Vitals: ${p.vitals.join(' • ')}'),
                const SizedBox(height: 14),
                OlmeraButton(
                  label: _loadingSummary
                      ? 'Summarizing...'
                      : 'AI Summarize Patient History',
                  variant: OlmeraButtonVariant.accent,
                  icon: Icons.auto_awesome_outlined,
                  loading: _loadingSummary,
                  onPressed: () => _summarize(p),
                ),
              ],
            ),
          ),
          if (_summary != null || _summaryErr != null) ...[
            const SizedBox(height: 12),
            OlmeraCard(
              borderColor: OlmeraColors.mist,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('AI Clinical Summary',
                      style: Theme.of(context).textTheme.titleMedium),
                  const SizedBox(height: 6),
                  Text(_summary ?? _summaryErr ?? ''),
                  const Divider(height: 16),
                  Text(
                    'AI-assisted summary for informational support. Verify against source records. Doctor to review and approve.',
                    style: Theme.of(context).textTheme.bodyMedium,
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _DoctorPrescriptionsTab extends ConsumerStatefulWidget {
  const _DoctorPrescriptionsTab();

  @override
  ConsumerState<_DoctorPrescriptionsTab> createState() =>
      _DoctorPrescriptionsTabState();
}

class _DoctorPrescriptionsTabState
    extends ConsumerState<_DoctorPrescriptionsTab> {
  final List<PrescriptionMedicine> _draftMeds = [];
  final _nameCtrl = TextEditingController();
  final _dosageCtrl = TextEditingController();
  final _freqCtrl = TextEditingController(text: '1-0-1 (After meals)');
  final _qtyCtrl = TextEditingController(text: '15 tablets');
  final _durCtrl = TextEditingController(text: '5 Days');
  final _instrCtrl = TextEditingController();
  String? _formError;

  @override
  void dispose() {
    _nameCtrl.dispose();
    _dosageCtrl.dispose();
    _freqCtrl.dispose();
    _qtyCtrl.dispose();
    _durCtrl.dispose();
    _instrCtrl.dispose();
    super.dispose();
  }

  void _addMedicine() {
    if (_nameCtrl.text.trim().isEmpty ||
        _dosageCtrl.text.trim().isEmpty ||
        _freqCtrl.text.trim().isEmpty ||
        _qtyCtrl.text.trim().isEmpty ||
        _durCtrl.text.trim().isEmpty) {
      setState(() => _formError = 'Complete all required medicine fields.');
      return;
    }
    setState(() {
      _formError = null;
      _draftMeds.add(
        PrescriptionMedicine(
          name: _nameCtrl.text.trim(),
          dosage: _dosageCtrl.text.trim(),
          frequency: _freqCtrl.text.trim(),
          quantity: _qtyCtrl.text.trim(),
          duration: _durCtrl.text.trim(),
          instructions: _instrCtrl.text.trim(),
        ),
      );
      _nameCtrl.clear();
      _dosageCtrl.clear();
      _instrCtrl.clear();
    });
  }

  void _submitPrescription() {
    if (_draftMeds.isEmpty) {
      setState(() => _formError = 'Add at least one medicine before submitting.');
      return;
    }
    final doctorName =
        ref.read(authProvider).session?.displayName ?? 'Dr. A Suresh';
    ref.read(clinicalStateProvider.notifier).addPrescription(
          Prescription(
            id: 'rx-${DateTime.now().millisecondsSinceEpoch}',
            patientId: 'pt-101',
            patientName: 'Venkata S.',
            doctorName: doctorName,
            date: 'Today',
            medicines: List.of(_draftMeds),
          ),
        );
    setState(() {
      _draftMeds.clear();
      _formError = null;
    });
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Multi-medicine prescription issued.')),
    );
  }

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Text('Issue Multi-Medicine Prescription',
              style: Theme.of(context).textTheme.headlineMedium),
          const SizedBox(height: 12),
          OlmeraCard(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                TextField(
                  controller: _nameCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Medicine Name *',
                    hintText: 'e.g. Amoxicillin',
                  ),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: _dosageCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Dosage *',
                    hintText: 'e.g. 500mg',
                  ),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: _freqCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Dosage Frequency *',
                  ),
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _qtyCtrl,
                        decoration:
                            const InputDecoration(labelText: 'Quantity *'),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: TextField(
                        controller: _durCtrl,
                        decoration:
                            const InputDecoration(labelText: 'Duration *'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: _instrCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Special Instructions',
                  ),
                ),
                if (_formError != null) ...[
                  const SizedBox(height: 8),
                  Text(_formError!,
                      style: const TextStyle(color: OlmeraColors.terracotta)),
                ],
                const SizedBox(height: 12),
                OlmeraButton(
                  label: 'Add Medicine to Prescription',
                  variant: OlmeraButtonVariant.outline,
                  icon: Icons.add,
                  onPressed: _addMedicine,
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
          if (_draftMeds.isNotEmpty) ...[
            Text('Added Medicines (${_draftMeds.length})',
                style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 8),
            ...List.generate(_draftMeds.length, (i) {
              final m = _draftMeds[i];
              return Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: OlmeraCard(
                  padding: const EdgeInsets.all(12),
                  child: Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text('${m.name} (${m.dosage})',
                                style: Theme.of(context).textTheme.titleMedium),
                            Text('${m.frequency} • ${m.quantity} • ${m.duration}'),
                          ],
                        ),
                      ),
                      IconButton(
                        icon: const Icon(Icons.delete_outline,
                            color: OlmeraColors.terracotta),
                        onPressed: () =>
                            setState(() => _draftMeds.removeAt(i)),
                      ),
                    ],
                  ),
                ),
              );
            }),
            const SizedBox(height: 8),
            OlmeraButton(
              label: 'Submit Complete Prescription',
              variant: OlmeraButtonVariant.accent,
              onPressed: _submitPrescription,
            ),
          ],
        ],
      ),
    );
  }
}

class _DoctorProfileTab extends ConsumerWidget {
  const _DoctorProfileTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(authProvider).session;
    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Text('Doctor Profile',
              style: Theme.of(context).textTheme.headlineMedium),
          const SizedBox(height: 12),
          OlmeraCard(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(session?.displayName ?? 'Doctor',
                    style: Theme.of(context).textTheme.titleLarge),
                Text(session?.email ?? '',
                    style: Theme.of(context).textTheme.bodyMedium),
                Text('Phone: ${session?.phone ?? "+91"}',
                    style: Theme.of(context).textTheme.bodyMedium),
                const SizedBox(height: 12),
                OlmeraButton(
                  label: 'Security & Preferences',
                  variant: OlmeraButtonVariant.outline,
                  onPressed: () => context.push('/settings'),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
