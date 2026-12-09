import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/network/olmera_api_client.dart';
import '../../core/services/notification_service.dart';
import '../../models/clinical_models.dart';
import '../../repositories/appointment_repository.dart';
import '../../widgets/olmera_primitives.dart';
import '../authentication/auth_provider.dart';
import '../clinical_state_provider.dart';

class DoctorsBookingScreen extends ConsumerStatefulWidget {
  const DoctorsBookingScreen({super.key});

  @override
  ConsumerState<DoctorsBookingScreen> createState() =>
      _DoctorsBookingScreenState();
}

class _DoctorsBookingScreenState extends ConsumerState<DoctorsBookingScreen> {
  final _searchCtrl = TextEditingController();
  final _api = OlmeraApiClient();
  final _repo = AppointmentRepository();
  String _selectedSpecialty = 'All';
  SlotType? _slotTypeFilter;

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  void _openBookingSheet(DoctorProfile doctor) {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (ctx) => _BookingBottomSheet(
        doctor: doctor,
        repo: _repo,
        api: _api,
        onBooked: (appt) async {
          final uid = ref.read(authProvider).session?.uid;
          await ref
              .read(clinicalStateProvider.notifier)
              .bookAppointment(appt, uid);
          await NotificationService.showPrivacySafeAppointmentReminder(
            id: appt.id.hashCode,
            whenLabel: '${appt.date} at ${appt.time}',
          );
          if (ctx.mounted) Navigator.of(ctx).pop();
          if (mounted) {
            ScaffoldMessenger.of(context).showSnackBar(
              SnackBar(
                content: Text(
                  'Booked ${appt.slotType.label} (${appt.durationMinutes} min) with ${appt.doctorName}',
                ),
              ),
            );
          }
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final doctors = ref.watch(clinicalStateProvider).doctors;
    final query = _searchCtrl.text.trim().toLowerCase();
    final specialties = ['All', 'Cardiology', 'Pediatrics', 'Neurology'];

    final filtered = doctors.where((d) {
      final matchSearch = query.isEmpty ||
          d.name.toLowerCase().includes(query) ||
          d.specialty.toLowerCase().includes(query) ||
          d.hospital.toLowerCase().includes(query);
      final matchSpec =
          _selectedSpecialty == 'All' || d.specialty == _selectedSpecialty;
      final matchType = _slotTypeFilter == null ||
          d.windows.any((w) => w.slotType == _slotTypeFilter);
      return matchSearch && matchSpec && matchType;
    }).toList();

    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Text('Find a Specialist',
              style: Theme.of(context).textTheme.headlineMedium),
          const SizedBox(height: 12),
          TextField(
            controller: _searchCtrl,
            onChanged: (_) => setState(() {}),
            decoration: const InputDecoration(
              prefixIcon: Icon(Icons.search),
              hintText: 'Search doctor, specialty, or hospital...',
            ),
          ),
          const SizedBox(height: 12),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: specialties.map((s) {
                final selected = _selectedSpecialty == s;
                return Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: ChoiceChip(
                    label: Text(s),
                    selected: selected,
                    onSelected: (_) => setState(() => _selectedSpecialty = s),
                  ),
                );
              }).toList(),
            ),
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            children: [
              FilterChip(
                label: const Text('All Types'),
                selected: _slotTypeFilter == null,
                onSelected: (_) => setState(() => _slotTypeFilter = null),
              ),
              FilterChip(
                label: const Text('In-Hospital'),
                selected: _slotTypeFilter == SlotType.inHospital,
                onSelected: (_) =>
                    setState(() => _slotTypeFilter = SlotType.inHospital),
              ),
              FilterChip(
                label: const Text('Telecalling'),
                selected: _slotTypeFilter == SlotType.telecalling,
                onSelected: (_) =>
                    setState(() => _slotTypeFilter = SlotType.telecalling),
              ),
            ],
          ),
          const SizedBox(height: 16),
          if (filtered.isEmpty)
            const StatusStateView(
              icon: Icons.search_off,
              title: 'No matching specialists',
              message: 'Try clearing your specialty or consultation type filter.',
            )
          else
            ...filtered.map(
              (doc) => Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: OlmeraCard(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Expanded(
                            child: Text(doc.name,
                                style: Theme.of(context).textTheme.titleLarge),
                          ),
                          Text(
                            '₹${doc.feeInr}',
                            style: Theme.of(context).textTheme.titleMedium,
                          ),
                        ],
                      ),
                      const SizedBox(height: 4),
                      Text(
                        '${doc.specialty} • ${doc.hospital}',
                        style: Theme.of(context).textTheme.bodyMedium,
                      ),
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: doc.windows
                            .map(
                              (w) => Chip(
                                visualDensity: VisualDensity.compact,
                                label: Text(
                                  '${w.slotType.label} • ${w.slotDurationMinutes} min (${w.hospitalName})',
                                  style: const TextStyle(fontSize: 12),
                                ),
                              ),
                            )
                            .toList(),
                      ),
                      const SizedBox(height: 12),
                      OlmeraButton(
                        label: 'Select Slot & Book',
                        variant: OlmeraButtonVariant.primary,
                        onPressed: () => _openBookingSheet(doc),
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

extension on String {
  bool includes(String other) => contains(other);
}

class _BookingBottomSheet extends StatefulWidget {
  final DoctorProfile doctor;
  final AppointmentRepository repo;
  final OlmeraApiClient api;
  final Future<void> Function(Appointment) onBooked;

  const _BookingBottomSheet({
    required this.doctor,
    required this.repo,
    required this.api,
    required this.onBooked,
  });

  @override
  State<_BookingBottomSheet> createState() => _BookingBottomSheetState();
}

class _BookingBottomSheetState extends State<_BookingBottomSheet> {
  late AvailabilityWindow _selectedWindow;
  String? _selectedSlot;
  String _selectedDate = 'Today';
  bool _verifying = false;

  @override
  void initState() {
    super.initState();
    _selectedWindow = widget.doctor.windows.first;
    final slots = widget.repo.generateSlotsForWindow(_selectedWindow);
    _selectedSlot = slots.isNotEmpty ? slots.first : null;
  }

  Future<void> _confirmBooking() async {
    if (_selectedSlot == null) return;
    setState(() => _verifying = true);
    await widget.api.verifyBookingPricing(
      serviceKey: _selectedWindow.slotType == SlotType.telecalling
          ? 'telecalling_consultation'
          : 'in_hospital_consultation',
      claimedBaseAmount: widget.doctor.feeInr,
    );
    final appt = Appointment(
      id: 'apt-${DateTime.now().millisecondsSinceEpoch}',
      doctorId: widget.doctor.id,
      doctorName: widget.doctor.name,
      specialty: widget.doctor.specialty,
      hospitalName: _selectedWindow.hospitalName,
      date: _selectedDate,
      time: _selectedSlot!,
      durationMinutes: _selectedWindow.slotDurationMinutes,
      slotType: _selectedWindow.slotType,
      status: VisitStatus.upcoming,
    );
    await widget.onBooked(appt);
    if (mounted) setState(() => _verifying = false);
  }

  @override
  Widget build(BuildContext context) {
    final slots = widget.repo.generateSlotsForWindow(_selectedWindow);
    return Padding(
      padding: EdgeInsets.only(
        left: 20,
        right: 20,
        top: 20,
        bottom: MediaQuery.of(context).viewInsets.bottom + 24,
      ),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Book ${widget.doctor.name}',
                style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: 12),
            Text('1. Choose Location & Consultation Type',
                style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 8),
            ...widget.doctor.windows.map((w) {
              final selected = w.id == _selectedWindow.id;
              return Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: ChoiceChip(
                  selected: selected,
                  label: Text(
                    '${w.slotType.label} • ${w.hospitalName} (${w.startTime}-${w.endTime}, ${w.slotDurationMinutes} min/slot)',
                  ),
                  onSelected: (_) {
                    final nextSlots = widget.repo.generateSlotsForWindow(w);
                    setState(() {
                      _selectedWindow = w;
                      _selectedSlot =
                          nextSlots.isNotEmpty ? nextSlots.first : null;
                    });
                  },
                ),
              );
            }),
            const SizedBox(height: 12),
            Text('2. Choose Date',
                style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              children: ['Today', 'Tomorrow', 'Next Monday'].map((d) {
                return ChoiceChip(
                  label: Text(d),
                  selected: _selectedDate == d,
                  onSelected: (_) => setState(() => _selectedDate = d),
                );
              }).toList(),
            ),
            const SizedBox(height: 12),
            Text(
              '3. Available ${_selectedWindow.slotDurationMinutes}-Minute Slots',
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: slots.map((s) {
                return ChoiceChip(
                  label: Text(s),
                  selected: _selectedSlot == s,
                  onSelected: (_) => setState(() => _selectedSlot = s),
                );
              }).toList(),
            ),
            const SizedBox(height: 18),
            OlmeraButton(
              label: _verifying
                  ? 'Confirming...'
                  : 'Confirm Booking (₹${widget.doctor.feeInr})',
              variant: OlmeraButtonVariant.accent,
              loading: _verifying,
              onPressed: _selectedSlot == null ? null : _confirmBooking,
            ),
          ],
        ),
      ),
    );
  }
}
