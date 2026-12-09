enum SlotType {
  inHospital,
  telecalling;

  String get label =>
      this == SlotType.inHospital ? 'In-Hospital' : 'Telecalling';
}

enum VisitStatus { upcoming, waiting, completed, cancelled }

class AvailabilityWindow {
  final String id;
  final String startTime; // HH:mm
  final String endTime; // HH:mm
  final SlotType slotType;
  final String hospitalName;
  final int slotDurationMinutes;

  const AvailabilityWindow({
    required this.id,
    required this.startTime,
    required this.endTime,
    required this.slotType,
    required this.hospitalName,
    required this.slotDurationMinutes,
  });
}

class DoctorProfile {
  final String id;
  final String name;
  final String specialty;
  final String hospital;
  final int feeInr;
  final String availabilityLabel;
  final String languages;
  final bool verified;
  final int defaultSlotDurationMinutes;
  final List<AvailabilityWindow> windows;

  const DoctorProfile({
    required this.id,
    required this.name,
    required this.specialty,
    required this.hospital,
    required this.feeInr,
    required this.availabilityLabel,
    required this.languages,
    required this.verified,
    required this.defaultSlotDurationMinutes,
    required this.windows,
  });
}

class Appointment {
  final String id;
  final String doctorId;
  final String doctorName;
  final String specialty;
  final String hospitalName;
  final String date;
  final String time;
  final int durationMinutes;
  final SlotType slotType;
  final VisitStatus status;
  final String? followUpNote;

  const Appointment({
    required this.id,
    required this.doctorId,
    required this.doctorName,
    required this.specialty,
    required this.hospitalName,
    required this.date,
    required this.time,
    required this.durationMinutes,
    required this.slotType,
    required this.status,
    this.followUpNote,
  });

  Appointment copyWith({
    String? date,
    String? time,
    VisitStatus? status,
    String? followUpNote,
  }) {
    return Appointment(
      id: id,
      doctorId: doctorId,
      doctorName: doctorName,
      specialty: specialty,
      hospitalName: hospitalName,
      date: date ?? this.date,
      time: time ?? this.time,
      durationMinutes: durationMinutes,
      slotType: slotType,
      status: status ?? this.status,
      followUpNote: followUpNote ?? this.followUpNote,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'doctorId': doctorId,
        'doctorName': doctorName,
        'specialty': specialty,
        'hospitalName': hospitalName,
        'date': date,
        'time': time,
        'durationMinutes': durationMinutes,
        'slotType': slotType.name,
        'status': status.name,
        if (followUpNote != null) 'followUpNote': followUpNote,
      };

  factory Appointment.fromJson(Map<String, dynamic> json) {
    return Appointment(
      id: json['id']?.toString() ?? '',
      doctorId: json['doctorId']?.toString() ?? '',
      doctorName: json['doctorName']?.toString() ?? '',
      specialty: json['specialty']?.toString() ?? '',
      hospitalName: json['hospitalName']?.toString() ?? '',
      date: json['date']?.toString() ?? '',
      time: json['time']?.toString() ?? '',
      durationMinutes: (json['durationMinutes'] as num?)?.toInt() ?? 20,
      slotType: json['slotType'] == 'telecalling'
          ? SlotType.telecalling
          : SlotType.inHospital,
      status: VisitStatus.values.firstWhere(
        (v) => v.name == json['status'],
        orElse: () => VisitStatus.upcoming,
      ),
      followUpNote: json['followUpNote']?.toString(),
    );
  }
}

class MedicalRecord {
  final String id;
  final String title;
  final String category; // Report, Prescription, Surgery, Allergy
  final String date;
  final bool sharedWithDoctor;
  final String? notes;

  const MedicalRecord({
    required this.id,
    required this.title,
    required this.category,
    required this.date,
    required this.sharedWithDoctor,
    this.notes,
  });

  MedicalRecord copyWith({bool? sharedWithDoctor}) {
    return MedicalRecord(
      id: id,
      title: title,
      category: category,
      date: date,
      sharedWithDoctor: sharedWithDoctor ?? this.sharedWithDoctor,
      notes: notes,
    );
  }
}

class PrescriptionMedicine {
  final String name;
  final String dosage;
  final String frequency;
  final String quantity;
  final String duration;
  final String instructions;

  const PrescriptionMedicine({
    required this.name,
    required this.dosage,
    required this.frequency,
    required this.quantity,
    required this.duration,
    required this.instructions,
  });
}

class Prescription {
  final String id;
  final String patientId;
  final String patientName;
  final String doctorName;
  final String date;
  final List<PrescriptionMedicine> medicines;

  const Prescription({
    required this.id,
    required this.patientId,
    required this.patientName,
    required this.doctorName,
    required this.date,
    required this.medicines,
  });
}

class FamilyMember {
  final String id;
  final String name;
  final String relation;
  final int age;
  final String bloodGroup;

  const FamilyMember({
    required this.id,
    required this.name,
    required this.relation,
    required this.age,
    required this.bloodGroup,
  });
}

class PatientSummaryItem {
  final String id;
  final String name;
  final int age;
  final String sex;
  final String chiefComplaint;
  final List<String> history;
  final List<String> medications;
  final List<String> allergies;
  final List<String> vitals;

  const PatientSummaryItem({
    required this.id,
    required this.name,
    required this.age,
    required this.sex,
    required this.chiefComplaint,
    required this.history,
    required this.medications,
    required this.allergies,
    required this.vitals,
  });
}
