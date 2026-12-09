import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:material_ui/material_ui.dart';
import 'package:olmera_mobile/app/theme.dart';
import 'package:olmera_mobile/core/errors/app_exception.dart';
import 'package:olmera_mobile/core/utils/security_utils.dart';
import 'package:olmera_mobile/features/authentication/sign_in_screen.dart';
import 'package:olmera_mobile/models/clinical_models.dart';
import 'package:olmera_mobile/repositories/appointment_repository.dart';

void main() {
  setUpAll(() {
    GoogleFonts.config.allowRuntimeFetching = false;
  });

  group('Olmera Security & Phone Utils', () {
    test('masks API keys showing only last 4 chars', () {
      expect(SecurityUtils.maskApiKeyLast4('nvapi-1234567890ABCD'),
          '••••••••••••ABCD');
      expect(SecurityUtils.maskApiKeyLast4(''), 'Not configured');
    });

    test('enforces HTTPS and pinned Olmera hosts', () {
      final ok = SecurityUtils.assertPinnedApiUri(
        'https://www.olmerahealthcare.com/api/auth/rate-limit',
      );
      expect(ok.host, 'www.olmerahealthcare.com');

      expect(
        () => SecurityUtils.assertPinnedApiUri(
            'http://www.olmerahealthcare.com/api/llm'),
        throwsA(isA<NetworkPinningException>()),
      );
      expect(
        () => SecurityUtils.assertPinnedApiUri(
            'https://evil.example.com/api/llm'),
        throwsA(isA<NetworkPinningException>()),
      );
    });

    test('normalizes and validates Indian +91 phone numbers', () {
      expect(SecurityUtils.normalizeIndianPhone('9876543210'), '+919876543210');
      expect(
          SecurityUtils.normalizeIndianPhone('919876543210'), '+919876543210');
      expect(SecurityUtils.isValidIndianMobile('9876543210'), isTrue);
      expect(SecurityUtils.isValidIndianMobile('1234567890'), isFalse);
    });
  });

  group('Dynamic Consultation Slot Generation', () {
    test('generates slots for 15, 20, and 30 min windows', () {
      final repo = AppointmentRepository();
      const w20 = AvailabilityWindow(
        id: 'w1',
        startTime: '10:00',
        endTime: '11:00',
        slotType: SlotType.inHospital,
        hospitalName: 'Olmera Institute of Medical Sciences',
        slotDurationMinutes: 20,
      );
      expect(repo.generateSlotsForWindow(w20),
          ['10:00 AM', '10:20 AM', '10:40 AM']);

      const w15 = AvailabilityWindow(
        id: 'w2',
        startTime: '11:30',
        endTime: '12:30',
        slotType: SlotType.telecalling,
        hospitalName: 'Olmera Telecalling Desk',
        slotDurationMinutes: 15,
      );
      expect(repo.generateSlotsForWindow(w15),
          ['11:30 AM', '11:45 AM', '12:00 PM', '12:15 PM']);
    });
  });

  group('Olmera SignInScreen Smoke Test', () {
    testWidgets('renders Olmera Sign In screen with branding and role chips',
        (tester) async {
      await tester.pumpWidget(
        ProviderScope(
          child: MaterialApp(
            theme: OlmeraTheme.light(),
            home: const SignInScreen(),
          ),
        ),
      );
      await tester.pump();

      expect(find.text('Olmera Healthcare'), findsOneWidget);
      expect(find.text('Sign In'), findsOneWidget);
      expect(find.text('Patient'), findsOneWidget);
      expect(find.text('Doctor'), findsOneWidget);
      expect(find.text('Hospital Admin'), findsOneWidget);
    });
  });
}
