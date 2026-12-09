import 'dart:convert';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../models/clinical_models.dart';

class AppointmentRepository {
  static const _cacheKeyPrefix = 'olmera_flutter_visits_v1';

  static const List<DoctorProfile> initialDoctors = [
    DoctorProfile(
      id: 'doc-sr-01',
      name: 'Dr. A Suresh',
      specialty: 'Cardiology',
      hospital: 'Olmera Institute of Medical Sciences',
      feeInr: 1500,
      availabilityLabel: 'Today',
      languages: 'English, Telugu',
      verified: true,
      defaultSlotDurationMinutes: 20,
      windows: [
        AvailabilityWindow(
          id: 'w-1',
          startTime: '10:00',
          endTime: '11:00',
          slotType: SlotType.inHospital,
          hospitalName: 'Olmera Institute of Medical Sciences',
          slotDurationMinutes: 20,
        ),
        AvailabilityWindow(
          id: 'w-2',
          startTime: '11:30',
          endTime: '12:30',
          slotType: SlotType.telecalling,
          hospitalName: 'Olmera Telecalling Desk',
          slotDurationMinutes: 15,
        ),
        AvailabilityWindow(
          id: 'w-3',
          startTime: '14:00',
          endTime: '16:00',
          slotType: SlotType.inHospital,
          hospitalName: 'Olmera Center for Health',
          slotDurationMinutes: 30,
        ),
      ],
    ),
    DoctorProfile(
      id: 'doc-ped-01',
      name: 'Dr. Meera Nair',
      specialty: 'Pediatrics',
      hospital: 'Olmera Center for Health',
      feeInr: 1200,
      availabilityLabel: 'Today',
      languages: 'English, Hindi',
      verified: true,
      defaultSlotDurationMinutes: 15,
      windows: [
        AvailabilityWindow(
          id: 'w-4',
          startTime: '10:00',
          endTime: '12:00',
          slotType: SlotType.inHospital,
          hospitalName: 'Olmera Center for Health',
          slotDurationMinutes: 15,
        ),
        AvailabilityWindow(
          id: 'w-5',
          startTime: '15:00',
          endTime: '17:00',
          slotType: SlotType.telecalling,
          hospitalName: 'Olmera Telecalling Desk',
          slotDurationMinutes: 10,
        ),
      ],
    ),
    DoctorProfile(
      id: 'doc-neu-01',
      name: 'Dr. Karthik Varma',
      specialty: 'Neurology',
      hospital: 'Olmera Care Hospital',
      feeInr: 1200,
      availabilityLabel: 'Tomorrow',
      languages: 'English, Telugu',
      verified: true,
      defaultSlotDurationMinutes: 30,
      windows: [
        AvailabilityWindow(
          id: 'w-6',
          startTime: '11:00',
          endTime: '13:00',
          slotType: SlotType.inHospital,
          hospitalName: 'Olmera Care Hospital',
          slotDurationMinutes: 30,
        ),
      ],
    ),
  ];

  static const List<Appointment> initialAppointments = [
    Appointment(
      id: 'apt-101',
      doctorId: 'doc-sr-01',
      doctorName: 'Dr. A Suresh',
      specialty: 'Cardiology',
      hospitalName: 'Olmera Institute of Medical Sciences',
      date: 'Today',
      time: '10:30 AM',
      durationMinutes: 20,
      slotType: SlotType.telecalling,
      status: VisitStatus.upcoming,
      followUpNote: 'Bring recent Lipid Profile report',
    ),
    Appointment(
      id: 'apt-099',
      doctorId: 'doc-ped-01',
      doctorName: 'Dr. Meera Nair',
      specialty: 'Pediatrics',
      hospitalName: 'Olmera Center for Health',
      date: '12 Nov 2026',
      time: '03:00 PM',
      durationMinutes: 15,
      slotType: SlotType.inHospital,
      status: VisitStatus.completed,
    ),
  ];

  /// Generates discrete slot labels for an AvailabilityWindow using its
  /// configured `slotDurationMinutes` (e.g. 10, 15, 20, 30 min).
  List<String> generateSlotsForWindow(AvailabilityWindow window) {
    int toMinutes(String hhmm) {
      final parts = hhmm.split(':');
      return int.parse(parts[0]) * 60 + int.parse(parts[1]);
    }

    String formatMinutes(int total) {
      final h24 = total ~/ 60;
      final m = total % 60;
      final period = h24 >= 12 ? 'PM' : 'AM';
      final h12 = h24 == 0 ? 12 : (h24 > 12 ? h24 - 12 : h24);
      final mm = m.toString().padLeft(2, '0');
      return '$h12:$mm $period';
    }

    final start = toMinutes(window.startTime);
    final end = toMinutes(window.endTime);
    final step = window.slotDurationMinutes.clamp(5, 120);
    final slots = <String>[];
    for (var t = start; t + step <= end; t += step) {
      slots.add(formatMinutes(t));
    }
    return slots;
  }

  Future<bool> isOnline() async {
    final results = await Connectivity().checkConnectivity();
    return results.any((r) => r != ConnectivityResult.none);
  }

  Future<void> cacheAppointments(String uid, List<Appointment> items) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(
      '$_cacheKeyPrefix:$uid',
      jsonEncode(items.map((e) => e.toJson()).toList()),
    );
  }

  Future<List<Appointment>> getCachedAppointments(String uid) async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString('$_cacheKeyPrefix:$uid');
    if (raw == null || raw.isEmpty) return [];
    try {
      final list = jsonDecode(raw) as List<dynamic>;
      return list
          .map((e) => Appointment.fromJson(e as Map<String, dynamic>))
          .toList();
    } catch (_) {
      return [];
    }
  }

  Future<void> clearCachedAppointments(String uid) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('$_cacheKeyPrefix:$uid');
  }
}
