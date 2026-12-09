import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../models/clinical_models.dart';
import '../../widgets/olmera_primitives.dart';
import '../authentication/auth_provider.dart';
import '../clinical_state_provider.dart';

class PatientVisitsScreen extends ConsumerWidget {
  const PatientVisitsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final visits = ref.watch(clinicalStateProvider).appointments;
    final uid = ref.watch(authProvider).session?.uid;
    final upcoming = visits
        .where((v) =>
            v.status == VisitStatus.upcoming || v.status == VisitStatus.waiting)
        .toList();
    final past = visits
        .where((v) =>
            v.status == VisitStatus.completed ||
            v.status == VisitStatus.cancelled)
        .toList();

    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Text('My Consultations',
              style: Theme.of(context).textTheme.headlineMedium),
          const SizedBox(height: 12),
          const OlmeraEmergencyBanner(),
          const SizedBox(height: 16),
          Text('Upcoming Visits',
              style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8),
          if (upcoming.isEmpty)
            const StatusStateView(
              icon: Icons.event_available_outlined,
              title: 'No upcoming visits',
              message: 'Book a specialist from the Doctors tab.',
            )
          else
            ...upcoming.map(
              (v) => Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: OlmeraCard(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text(
                            '${v.slotType.label} • ${v.durationMinutes} min',
                            style: TextStyle(
                              color: Theme.of(context).colorScheme.primary,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          Text(v.status.name.toUpperCase(),
                              style: Theme.of(context).textTheme.bodyMedium),
                        ],
                      ),
                      const SizedBox(height: 6),
                      Text(v.doctorName,
                          style: Theme.of(context).textTheme.titleLarge),
                      Text('${v.specialty} • ${v.hospitalName}',
                          style: Theme.of(context).textTheme.bodyMedium),
                      const SizedBox(height: 4),
                      Text('${v.date} at ${v.time}',
                          style: Theme.of(context).textTheme.bodyLarge),
                      if (v.followUpNote != null) ...[
                        const SizedBox(height: 6),
                        Text('Follow-up: ${v.followUpNote}',
                            style: Theme.of(context).textTheme.bodyMedium),
                      ],
                      const SizedBox(height: 12),
                      Row(
                        children: [
                          Expanded(
                            child: OlmeraButton(
                              label: 'Reschedule',
                              variant: OlmeraButtonVariant.outline,
                              onPressed: () {
                                ref
                                    .read(clinicalStateProvider.notifier)
                                    .rescheduleAppointment(
                                      v.id,
                                      'Tomorrow',
                                      '11:30 AM',
                                      uid,
                                    );
                              },
                            ),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: OlmeraButton(
                              label: 'Cancel',
                              variant: OlmeraButtonVariant.danger,
                              onPressed: () {
                                ref
                                    .read(clinicalStateProvider.notifier)
                                    .cancelAppointment(v.id, uid);
                              },
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ),
          const SizedBox(height: 16),
          Text('Consultation History',
              style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8),
          ...past.map(
            (v) => Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: OlmeraCard(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('${v.doctorName} (${v.specialty})',
                        style: Theme.of(context).textTheme.titleMedium),
                    const SizedBox(height: 4),
                    Text(
                      '${v.date} • ${v.time} • ${v.status.name.toUpperCase()}',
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
