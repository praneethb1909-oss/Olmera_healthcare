/**
 * Olmera Healthcare - Consultation Slot Management Test Suite
 *
 * Tests:
 * 1. Dynamic slot durations (10, 15, 20, 30, and custom 25 min)
 * 2. Dual slot types (In-person vs Tele-consultation separate windows)
 * 3. Non-contiguous availability windows (e.g. 10:00-11:00, gap 11:00-11:30, 11:30-12:30)
 * 4. Multi-location scheduling & location filtering
 * 5. Overlapping window validation & booked-appointment collision filtering
 */

import assert from 'node:assert/strict';
import {
  DoctorSlotWindow,
  generateBookableSlotsForDate,
  getDoctorLocationsForType,
  validateSlotWindows,
} from '../clinical/slotManagement';

function runSlotTests(): void {
  // 1. Non-contiguous windows + mixed durations + dual slot types + multi-location
  const windows: DoctorSlotWindow[] = [
    {
      id: 'w1',
      slotType: 'In-person',
      startTime: '10:00',
      endTime: '11:00',
      durationMinutes: 15,
      locationName: 'GMR Varalakshmi Care Hospital, Rajam',
    },
    // Gap 11:00 - 11:30 (unavailable)
    {
      id: 'w2',
      slotType: 'In-person',
      startTime: '11:30',
      endTime: '12:30',
      durationMinutes: 30,
      locationName: 'Olmera Institute of Medical Sciences, Visakhapatnam',
    },
    {
      id: 'w3',
      slotType: 'Tele-consultation',
      startTime: '16:00',
      endTime: '16:50',
      durationMinutes: 25, // custom 25-min duration
      locationName: 'Tele-consultation (Remote PSTN / Video)',
    },
    {
      id: 'w4',
      slotType: 'Tele-consultation',
      startTime: '18:00',
      endTime: '18:30',
      durationMinutes: 10,
      locationName: 'Tele-consultation (Remote PSTN / Video)',
    },
  ];

  assert.equal(validateSlotWindows(windows).valid, true);

  // Overlapping window must be rejected
  const overlapping: DoctorSlotWindow[] = [
    ...windows,
    {
      id: 'w-overlap',
      slotType: 'In-person',
      startTime: '10:30',
      endTime: '11:30',
      durationMinutes: 20,
      locationName: 'Olmera Care Hospital, Srikakulam',
    },
  ];
  assert.equal(validateSlotWindows(overlapping).valid, false);

  const doctorConfig = { slot_windows: windows };

  // 2. Locations for In-person should list both hospitals
  const inPersonLocs = getDoctorLocationsForType(doctorConfig, 'In-person');
  assert.deepEqual(inPersonLocs, [
    'GMR Varalakshmi Care Hospital, Rajam',
    'Olmera Institute of Medical Sciences, Visakhapatnam',
  ]);

  // 3. In-person slots across both non-contiguous windows (11:00-11:30 excluded)
  const inPersonAll = generateBookableSlotsForDate({
    doctor: doctorConfig,
    appointmentType: 'In-person',
  });
  // 10:00-11:00 @ 15m = 4 slots (10:00, 10:15, 10:30, 10:45) + 11:30-12:30 @ 30m = 2 slots (11:30, 12:00)
  assert.equal(inPersonAll.length, 6);
  assert.ok(!inPersonAll.some(s => s.time === '11:00:00' || s.time === '11:15:00'));
  assert.equal(inPersonAll[0].durationMinutes, 15);
  assert.equal(inPersonAll[4].durationMinutes, 30);

  // 4. Filter by specific hospital location
  const vizagOnly = generateBookableSlotsForDate({
    doctor: doctorConfig,
    appointmentType: 'In-person',
    selectedLocation: 'Olmera Institute of Medical Sciences, Visakhapatnam',
  });
  assert.equal(vizagOnly.length, 2);
  assert.equal(vizagOnly[0].time, '11:30:00');

  // 5. Tele-consultation slots (separate timings & custom 25m + 10m durations)
  const teleSlots = generateBookableSlotsForDate({
    doctor: doctorConfig,
    appointmentType: 'Tele-consultation',
  });
  // 16:00-16:50 @ 25m = 2 slots (16:00, 16:25) + 18:00-18:30 @ 10m = 3 slots (18:00, 18:10, 18:20)
  assert.equal(teleSlots.length, 5);
  assert.equal(teleSlots[0].durationMinutes, 25);
  assert.equal(teleSlots[2].durationMinutes, 10);

  // 6. Booked-appointment collision filtering (10:15 booked for 20 min blocks 10:15 and 10:30)
  const afterBooking = generateBookableSlotsForDate({
    doctor: doctorConfig,
    appointmentType: 'In-person',
    bookedAppointments: [
      { appointment_time: '10:15:00', duration_minutes: 20, status: 'confirmed' },
      { appointment_time: '11:30:00', duration_minutes: 30, status: 'cancelled' }, // cancelled must NOT block
    ],
  });
  assert.ok(!afterBooking.some(s => s.time === '10:15:00' || s.time === '10:30:00'));
  assert.ok(afterBooking.some(s => s.time === '10:00:00'));
  assert.ok(afterBooking.some(s => s.time === '11:30:00'));

  console.log('All Olmera Consultation Slot Management tests passed.');
}

runSlotTests();
