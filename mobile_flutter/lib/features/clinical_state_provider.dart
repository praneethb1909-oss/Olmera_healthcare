import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../models/clinical_models.dart';
import '../repositories/appointment_repository.dart';
import '../repositories/clinical_repository.dart';

class ClinicalState {
  final List<DoctorProfile> doctors;
  final List<Appointment> appointments;
  final List<MedicalRecord> records;
  final List<Prescription> prescriptions;
  final List<FamilyMember> familyMembers;
  final List<PatientSummaryItem> patients;
  final bool acceptingAppointments;

  const ClinicalState({
    required this.doctors,
    required this.appointments,
    required this.records,
    required this.prescriptions,
    required this.familyMembers,
    required this.patients,
    this.acceptingAppointments = true,
  });

  ClinicalState copyWith({
    List<DoctorProfile>? doctors,
    List<Appointment>? appointments,
    List<MedicalRecord>? records,
    List<Prescription>? prescriptions,
    List<FamilyMember>? familyMembers,
    List<PatientSummaryItem>? patients,
    bool? acceptingAppointments,
  }) {
    return ClinicalState(
      doctors: doctors ?? this.doctors,
      appointments: appointments ?? this.appointments,
      records: records ?? this.records,
      prescriptions: prescriptions ?? this.prescriptions,
      familyMembers: familyMembers ?? this.familyMembers,
      patients: patients ?? this.patients,
      acceptingAppointments:
          acceptingAppointments ?? this.acceptingAppointments,
    );
  }
}

class ClinicalStateNotifier extends Notifier<ClinicalState> {
  final _appointmentRepo = AppointmentRepository();

  @override
  ClinicalState build() {
    return const ClinicalState(
      doctors: AppointmentRepository.initialDoctors,
      appointments: AppointmentRepository.initialAppointments,
      records: ClinicalRepository.initialRecords,
      prescriptions: ClinicalRepository.initialPrescriptions,
      familyMembers: ClinicalRepository.initialFamily,
      patients: ClinicalRepository.initialPatients,
    );
  }

  Future<void> bookAppointment(Appointment appointment, String? uid) async {
    final next = [appointment, ...state.appointments];
    state = state.copyWith(appointments: next);
    if (uid != null && uid.isNotEmpty) {
      await _appointmentRepo.cacheAppointments(uid, next);
    }
  }

  Future<void> cancelAppointment(String id, String? uid) async {
    final next = state.appointments
        .map((a) =>
            a.id == id ? a.copyWith(status: VisitStatus.cancelled) : a)
        .toList();
    state = state.copyWith(appointments: next);
    if (uid != null && uid.isNotEmpty) {
      await _appointmentRepo.cacheAppointments(uid, next);
    }
  }

  Future<void> rescheduleAppointment(
    String id,
    String newDate,
    String newTime,
    String? uid,
  ) async {
    final next = state.appointments
        .map((a) => a.id == id ? a.copyWith(date: newDate, time: newTime) : a)
        .toList();
    state = state.copyWith(appointments: next);
    if (uid != null && uid.isNotEmpty) {
      await _appointmentRepo.cacheAppointments(uid, next);
    }
  }

  void addMedicalRecord(MedicalRecord record) {
    state = state.copyWith(records: [record, ...state.records]);
  }

  void toggleRecordConsent(String id, bool shared) {
    state = state.copyWith(
      records: state.records
          .map((r) => r.id == id ? r.copyWith(sharedWithDoctor: shared) : r)
          .toList(),
    );
  }

  void addFamilyMember(FamilyMember member) {
    state = state.copyWith(
      familyMembers: [...state.familyMembers, member],
    );
  }

  void addPrescription(Prescription prescription) {
    state = state.copyWith(
      prescriptions: [prescription, ...state.prescriptions],
    );
  }

  void setAcceptingAppointments(bool accepting) {
    state = state.copyWith(acceptingAppointments: accepting);
  }
}

final clinicalStateProvider =
    NotifierProvider<ClinicalStateNotifier, ClinicalState>(
  ClinicalStateNotifier.new,
);
