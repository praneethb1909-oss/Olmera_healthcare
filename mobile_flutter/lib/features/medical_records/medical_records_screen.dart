import 'package:file_selector/file_selector.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import '../../models/clinical_models.dart';
import '../../widgets/olmera_primitives.dart';
import '../clinical_state_provider.dart';

class MedicalRecordsScreen extends ConsumerStatefulWidget {
  const MedicalRecordsScreen({super.key});

  @override
  ConsumerState<MedicalRecordsScreen> createState() =>
      _MedicalRecordsScreenState();
}

class _MedicalRecordsScreenState extends ConsumerState<MedicalRecordsScreen> {
  String _selectedCategory = 'All';

  Future<void> _scanWithCamera() async {
    final picker = ImagePicker();
    final image = await picker.pickImage(source: ImageSource.camera);
    if (image == null) return;
    ref.read(clinicalStateProvider.notifier).addMedicalRecord(
          MedicalRecord(
            id: 'rec-${DateTime.now().millisecondsSinceEpoch}',
            title: 'Scanned Report (${image.name})',
            category: 'Report',
            date: 'Today',
            sharedWithDoctor: false,
          ),
        );
  }

  Future<void> _uploadDocument() async {
    const typeGroup = XTypeGroup(
      label: 'Medical Reports',
      extensions: ['pdf', 'png', 'jpg', 'jpeg'],
    );
    final file = await openFile(acceptedTypeGroups: [typeGroup]);
    if (file == null) return;
    ref.read(clinicalStateProvider.notifier).addMedicalRecord(
          MedicalRecord(
            id: 'rec-${DateTime.now().millisecondsSinceEpoch}',
            title: file.name,
            category: 'Report',
            date: 'Today',
            sharedWithDoctor: false,
          ),
        );
  }

  @override
  Widget build(BuildContext context) {
    final records = ref.watch(clinicalStateProvider).records;
    final categories = ['All', 'Report', 'Prescription', 'Allergy', 'Surgery'];
    final filtered = _selectedCategory == 'All'
        ? records
        : records.where((r) => r.category == _selectedCategory).toList();

    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Text('Medical Timeline & Records',
              style: Theme.of(context).textTheme.headlineMedium),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                child: OlmeraButton(
                  label: 'Scan Report',
                  icon: Icons.camera_alt_outlined,
                  variant: OlmeraButtonVariant.accent,
                  onPressed: _scanWithCamera,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: OlmeraButton(
                  label: 'Upload PDF',
                  icon: Icons.upload_file_outlined,
                  variant: OlmeraButtonVariant.outline,
                  onPressed: _uploadDocument,
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: categories.map((c) {
                return Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: ChoiceChip(
                    label: Text(c),
                    selected: _selectedCategory == c,
                    onSelected: (_) => setState(() => _selectedCategory = c),
                  ),
                );
              }).toList(),
            ),
          ),
          const SizedBox(height: 14),
          ...filtered.map(
            (rec) => Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: OlmeraCard(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Chip(
                          label: Text(rec.category),
                          visualDensity: VisualDensity.compact,
                        ),
                        Text(rec.date,
                            style: Theme.of(context).textTheme.bodyMedium),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Text(rec.title,
                        style: Theme.of(context).textTheme.titleMedium),
                    if (rec.notes != null) ...[
                      const SizedBox(height: 4),
                      Text(rec.notes!,
                          style: Theme.of(context).textTheme.bodyMedium),
                    ],
                    const SizedBox(height: 8),
                    SwitchListTile(
                      contentPadding: EdgeInsets.zero,
                      title: const Text('Share with assigned doctor'),
                      value: rec.sharedWithDoctor,
                      onChanged: (v) => ref
                          .read(clinicalStateProvider.notifier)
                          .toggleRecordConsent(rec.id, v),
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
