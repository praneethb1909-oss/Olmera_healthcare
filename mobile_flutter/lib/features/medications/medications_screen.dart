import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/services/notification_service.dart';
import '../../widgets/olmera_primitives.dart';
import '../clinical_state_provider.dart';

class MedicationsScreen extends ConsumerWidget {
  const MedicationsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final prescriptions = ref.watch(clinicalStateProvider).prescriptions;

    return Scaffold(
      appBar: AppBar(title: const Text('Prescriptions & Medications')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          OlmeraButton(
            label: 'Test Privacy-Safe Medication Reminder',
            variant: OlmeraButtonVariant.outline,
            icon: Icons.alarm_outlined,
            onPressed: () async {
              await NotificationService.showPrivacySafeMedicationReminder(
                id: 9001,
                timeSlot: 'Evening',
              );
              if (context.mounted) {
                ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(
                    content: Text(
                      'Privacy-safe medication reminder dispatched (no drug names on lock screen).',
                    ),
                  ),
                );
              }
            },
          ),
          const SizedBox(height: 16),
          if (prescriptions.isEmpty)
            const StatusStateView(
              icon: Icons.medication_outlined,
              title: 'No prescriptions yet',
              message: 'Issued prescriptions will appear here.',
            )
          else
            ...prescriptions.map(
              (rx) => Padding(
                padding: const EdgeInsets.only(bottom: 14),
                child: OlmeraCard(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text(rx.doctorName,
                              style: Theme.of(context).textTheme.titleMedium),
                          Text(rx.date,
                              style: Theme.of(context).textTheme.bodyMedium),
                        ],
                      ),
                      const Divider(height: 18),
                      ...rx.medicines.map(
                        (m) => Padding(
                          padding: const EdgeInsets.only(bottom: 10),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text('${m.name} (${m.dosage})',
                                  style:
                                      Theme.of(context).textTheme.titleMedium),
                              Text(
                                'Frequency: ${m.frequency} • Qty: ${m.quantity} • Duration: ${m.duration}',
                                style: Theme.of(context).textTheme.bodyMedium,
                              ),
                              if (m.instructions.isNotEmpty)
                                Text(
                                  'Instructions: ${m.instructions}',
                                  style: Theme.of(context).textTheme.bodyMedium,
                                ),
                            ],
                          ),
                        ),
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
