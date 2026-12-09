import 'package:material_ui/material_ui.dart';
import '../../widgets/olmera_primitives.dart';

class NotificationsScreen extends StatelessWidget {
  const NotificationsScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final items = const [
      (
        'Olmera Appointment Reminder',
        'You have an upcoming telecalling visit today at 10:30 AM.',
        '15m ago'
      ),
      (
        'Olmera Medication Reminder',
        'Scheduled morning dose reminder. Open Prescriptions for instructions.',
        '2h ago'
      ),
      (
        'Medical Record Consent Updated',
        'Lipid Profile & HbA1c sharing preference saved.',
        'Yesterday'
      ),
    ];

    return Scaffold(
      appBar: AppBar(title: const Text('Notifications')),
      body: ListView.separated(
        padding: const EdgeInsets.all(16),
        itemCount: items.length + 1,
        separatorBuilder: (_, _) => const SizedBox(height: 12),
        itemBuilder: (context, index) {
          if (index == 0) {
            return const StatusStateView(
              icon: Icons.lock_outline,
              title: 'Lock-Screen Privacy Active',
              message:
                  'Push alerts hide diagnoses, lab values, and PHI from your lock screen.',
            );
          }
          final item = items[index - 1];
          return OlmeraCard(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Expanded(
                      child: Text(item.$1,
                          style: Theme.of(context).textTheme.titleMedium),
                    ),
                    Text(item.$3,
                        style: Theme.of(context).textTheme.bodyMedium),
                  ],
                ),
                const SizedBox(height: 6),
                Text(item.$2, style: Theme.of(context).textTheme.bodyMedium),
              ],
            ),
          );
        },
      ),
    );
  }
}
