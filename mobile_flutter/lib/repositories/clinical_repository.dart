import '../models/clinical_models.dart';

class ClinicalRepository {
  static const List<MedicalRecord> initialRecords = [
    MedicalRecord(
      id: 'rec-1',
      title: 'Lipid Profile & HbA1c',
      category: 'Report',
      date: '18 Nov 2026',
      sharedWithDoctor: true,
      notes: 'LDL 148 mg/dL, HbA1c 6.4%',
    ),
    MedicalRecord(
      id: 'rec-2',
      title: 'Cardiology Prescription',
      category: 'Prescription',
      date: '12 Nov 2026',
      sharedWithDoctor: true,
      notes: 'Amlodipine 5mg OD, Metformin 500mg BID',
    ),
    MedicalRecord(
      id: 'rec-3',
      title: 'Penicillin Allergy',
      category: 'Allergy',
      date: 'Verified 2024',
      sharedWithDoctor: true,
      notes: 'Mild urticaria reaction reported',
    ),
    MedicalRecord(
      id: 'rec-4',
      title: 'Appendectomy (Laparoscopic)',
      category: 'Surgery',
      date: 'Aug 2021',
      sharedWithDoctor: true,
      notes: 'Uncomplicated recovery',
    ),
  ];

  static const List<FamilyMember> initialFamily = [
    FamilyMember(
      id: 'fam-1',
      name: 'Lakshmi Burada',
      relation: 'Mother',
      age: 58,
      bloodGroup: 'O+',
    ),
    FamilyMember(
      id: 'fam-2',
      name: 'Rohan Burada',
      relation: 'Son',
      age: 9,
      bloodGroup: 'B+',
    ),
  ];

  static const List<Prescription> initialPrescriptions = [
    Prescription(
      id: 'rx-101',
      patientId: 'pt-101',
      patientName: 'Venkata S.',
      doctorName: 'Dr. A Suresh',
      date: '18 Nov 2026',
      medicines: [
        PrescriptionMedicine(
          name: 'Metformin 500mg',
          dosage: '500mg',
          frequency: '1-0-1 (After meals)',
          quantity: '30 tablets',
          duration: '15 Days',
          instructions: 'Monitor fasting blood glucose weekly.',
        ),
        PrescriptionMedicine(
          name: 'Amlodipine 5mg',
          dosage: '5mg',
          frequency: '1-0-0 (Morning)',
          quantity: '30 tablets',
          duration: '30 Days',
          instructions: 'Check morning BP before dose.',
        ),
      ],
    ),
  ];

  static const List<PatientSummaryItem> initialPatients = [
    PatientSummaryItem(
      id: 'pt-101',
      name: 'Venkata S.',
      age: 54,
      sex: 'Male',
      chiefComplaint: 'Intermittent chest tightness on exertion for 3 days',
      history: ['Hypertension [Visit 12 Mar]', 'Type 2 Diabetes [Visit 12 Mar]'],
      medications: ['Metformin 500mg BID', 'Amlodipine 5mg OD'],
      allergies: ['Penicillin'],
      vitals: ['BP 142/88 mmHg', 'Pulse 84 bpm', 'SpO2 98%'],
    ),
    PatientSummaryItem(
      id: 'pt-102',
      name: 'Ananya R.',
      age: 32,
      sex: 'Female',
      chiefComplaint: 'Recurring migraine episodes over 2 weeks',
      history: ['Migraine without aura [Visit 04 Oct]'],
      medications: ['Sumatriptan 50mg PRN'],
      allergies: [],
      vitals: ['BP 118/76 mmHg', 'Pulse 72 bpm', 'SpO2 99%'],
    ),
  ];
}
