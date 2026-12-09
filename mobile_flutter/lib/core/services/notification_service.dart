import 'package:flutter_local_notifications/flutter_local_notifications.dart';

/// Lock-screen-safe local notifications service.
///
/// Security rule: Notifications MUST NEVER display medical details,
/// diagnoses, lab test names, or PHI on the device lock screen.
class NotificationService {
  static final FlutterLocalNotificationsPlugin _plugin =
      FlutterLocalNotificationsPlugin();
  static bool _initialized = false;

  static Future<void> initialize() async {
    if (_initialized) return;
    const androidSettings =
        AndroidInitializationSettings('@mipmap/ic_launcher');
    const iosSettings = DarwinInitializationSettings(
      requestAlertPermission: true,
      requestBadgePermission: false,
      requestSoundPermission: true,
    );
    const settings = InitializationSettings(
      android: androidSettings,
      iOS: iosSettings,
    );
    await _plugin.initialize(settings: settings);
    _initialized = true;
  }

  static Future<void> showPrivacySafeAppointmentReminder({
    required int id,
    required String whenLabel,
  }) async {
    await initialize();
    const androidDetails = AndroidNotificationDetails(
      'olmera_appointments',
      'Olmera Appointments',
      channelDescription: 'Privacy-safe appointment and medication reminders',
      importance: Importance.high,
      priority: Priority.high,
      visibility: NotificationVisibility.private,
    );
    const iosDetails = DarwinNotificationDetails();
    await _plugin.show(
      id: id,
      title: 'Olmera Appointment Reminder',
      body: 'You have an upcoming visit ($whenLabel). Open Olmera to view details.',
      notificationDetails: const NotificationDetails(
        android: androidDetails,
        iOS: iosDetails,
      ),
    );
  }

  static Future<void> showPrivacySafeMedicationReminder({
    required int id,
    required String timeSlot,
  }) async {
    await initialize();
    const androidDetails = AndroidNotificationDetails(
      'olmera_medications',
      'Olmera Medication Reminders',
      channelDescription: 'Privacy-safe medication schedule reminders',
      importance: Importance.defaultImportance,
      visibility: NotificationVisibility.private,
    );
    await _plugin.show(
      id: id,
      title: 'Olmera Medication Reminder',
      body: 'Scheduled $timeSlot dose reminder. Open Olmera for instructions.',
      notificationDetails: const NotificationDetails(
        android: androidDetails,
        iOS: DarwinNotificationDetails(),
      ),
    );
  }
}
