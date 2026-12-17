/**
 * Olmera Healthcare - End-to-End Workflow & API Verification Suite
 *
 * Covers Phase 2 deliverables:
 * 1. Slot Management (available_days, isSlotInPast, excluding cancelled/rejected)
 * 2. Appointment Service (atomic double-booking rejection, past-slot rejection, lifecycle & role-gating)
 * 3. Partner Service (lab requisition -> report upload -> medical_reports & doctor notification; invalid ID throws)
 * 4. Pharmacy Order Service (order creation, fulfillment transitions, OTP verification, document attachment)
 * 5. RBAC (lab_technician & pharmacist permissions)
 * 6. API Handlers (CSRF, auth, fee validation, rate-limit fallback with mock req/res)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// Minimal localStorage polyfill for Node/tsx execution
// ---------------------------------------------------------------------------
const memoryLocalStorage = new Map<string, string>();
if (typeof (globalThis as any).localStorage === 'undefined') {
  (globalThis as any).localStorage = {
    getItem(key: string) {
      return memoryLocalStorage.has(key) ? memoryLocalStorage.get(key)! : null;
    },
    setItem(key: string, value: string) {
      memoryLocalStorage.set(key, String(value));
    },
    removeItem(key: string) {
      memoryLocalStorage.delete(key);
    },
    clear() {
      memoryLocalStorage.clear();
    },
  };
}

import {
  formatLocalDateISO,
  generateBookableSlotsForDate,
  isSlotInPast,
} from '../clinical/slotManagement';
import {
  bookAppointmentAtomic,
  getAllowedNextStatuses,
  normalizeAppointmentStatus,
  transitionAppointmentStatus,
} from '../clinical/appointmentService';
import { partnerService } from '../clinical/partnerService';
import { pharmacyOrderService } from '../clinical/pharmacyOrderService';
import { HOSPITAL_ROLES, hasHospitalPermission } from '../auth/rbac';
import paymentsVerifyHandler from '../../../api/payments/verify';
import llmHandler, { checkPersistentRateLimit } from '../../../api/llm';
import authRateLimitHandler from '../../../api/auth/rate-limit';
import aiSummarizeHandler from '../../../api/ai/summarize';

// ---------------------------------------------------------------------------
// Test Runner Harness
// ---------------------------------------------------------------------------
let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ✔ PASS: ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  ✘ FAIL: ${name} -> ${err?.message || err}`);
  }
}

interface MockRes {
  statusCode: number;
  headers: Record<string, string>;
  body: any;
  ended: boolean;
  status: (code: number) => MockRes;
  setHeader: (k: string, v: string) => void;
  json: (data: any) => MockRes;
  end: () => MockRes;
}

function createMockRes(): MockRes {
  const res: MockRes = {
    statusCode: 200,
    headers: {},
    body: undefined,
    ended: false,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    setHeader(k: string, v: string) {
      this.headers[k] = v;
    },
    json(data: any) {
      this.body = data;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    },
  };
  return res;
}

function createMockReq(opts: {
  method?: string;
  headers?: Record<string, string>;
  body?: any;
  ip?: string;
}) {
  return {
    method: opts.method ?? 'POST',
    headers: opts.headers ?? {},
    body: opts.body ?? {},
    socket: { remoteAddress: opts.ip ?? '127.0.0.1' },
  };
}

function futureDateISO(daysAhead = 5): string {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  return formatLocalDateISO(d);
}

function pastDateISO(daysAgo = 3): string {
  const d = new Date(Date.now() - daysAgo * 86_400_000);
  return formatLocalDateISO(d);
}

// ---------------------------------------------------------------------------
// Test Suites
// ---------------------------------------------------------------------------
async function runAll() {
  console.log('\n======================================================');
  console.log('  OLMERA HEALTHCARE - E2E WORKFLOW & API VERIFICATION');
  console.log('======================================================\n');

  // 1. Slot Management
  console.log('[1/6] Testing Slot Management (available_days, isSlotInPast, cancelled/rejected exclusion)...');
  await test('available_days filters out non-working days and allows matching days', () => {
    const doctor = {
      available_days: ['Monday', 'Wednesday'],
      slot_windows: [
        {
          id: 'w-mon',
          slotType: 'In-person' as const,
          startTime: '10:00',
          endTime: '11:00',
          durationMinutes: 30,
          locationName: 'Olmera Center for Health',
        },
      ],
    };
    const sundaySlots = generateBookableSlotsForDate({
      doctor,
      appointmentType: 'In-person',
      dayName: 'Sunday',
      selectedDate: futureDateISO(7),
    });
    assert.equal(sundaySlots.length, 0);

    const mondaySlots = generateBookableSlotsForDate({
      doctor,
      appointmentType: 'In-person',
      dayName: 'Monday',
      selectedDate: futureDateISO(7),
    });
    assert.equal(mondaySlots.length, 2);
  });

  await test('isSlotInPast rejects past dates/times and accepts future slots', () => {
    const now = new Date(2026, 5, 15, 14, 0, 0); // 14:00 local
    assert.equal(isSlotInPast('2026-06-14', '18:00', now, 0), true);
    assert.equal(isSlotInPast('2026-06-15', '14:30', now, 60), true); // within 60m lead time
    assert.equal(isSlotInPast('2026-06-15', '15:30', now, 60), false);
    assert.equal(isSlotInPast('2026-06-16', '09:00', now, 60), false);
  });

  await test('generateBookableSlotsForDate excludes cancelled/rejected from blocking slots', () => {
    const doctor = {
      available_days: ['Tuesday'],
      slot_windows: [
        {
          id: 'w-tue',
          slotType: 'In-person' as const,
          startTime: '09:00',
          endTime: '10:00',
          durationMinutes: 30,
          locationName: 'Olmera Center for Health',
        },
      ],
    };
    const slots = generateBookableSlotsForDate({
      doctor,
      appointmentType: 'In-person',
      dayName: 'Tuesday',
      selectedDate: futureDateISO(5),
      bookedAppointments: [
        { appointment_time: '09:00:00', duration_minutes: 30, status: 'cancelled' },
        { appointment_time: '09:30:00', duration_minutes: 30, status: 'rejected' },
      ],
    });
    assert.equal(slots.length, 2);
  });

  // 2. Appointment Service
  console.log('\n[2/6] Testing Appointment Service (atomic booking, double-booking, lifecycle, role-gating)...');
  localStorage.clear();
  const targetDate = futureDateISO(4);
  let createdAptId = '';

  await test('bookAppointmentAtomic books a valid future slot in scheduled status', async () => {
    const res = await bookAppointmentAtomic({
      patient_id: 'pat-e2e-1',
      patient_name: 'Asha Rao',
      doctor_id: 'doc-e2e-1',
      doctor_name: 'Dr. A Suresh',
      appointment_date: targetDate,
      appointment_time: '11:00',
      duration_minutes: 20,
      type: 'In-person',
      fee: 1200,
    });
    assert.equal(res.success, true);
    assert.equal(res.appointment?.status, 'scheduled');
    assert.ok(res.appointment?.id);
    assert.ok(res.appointment?.slot_id);
    createdAptId = res.appointment!.id;
  });

  await test('bookAppointmentAtomic rejects double-booking the same doctor/date/time', async () => {
    const res = await bookAppointmentAtomic({
      patient_id: 'pat-e2e-2',
      doctor_id: 'doc-e2e-1',
      appointment_date: targetDate,
      appointment_time: '11:00',
    });
    assert.equal(res.success, false);
    assert.match(res.error || '', /already been booked/i);
  });

  await test('bookAppointmentAtomic rejects past-date / past-slot bookings', async () => {
    const res = await bookAppointmentAtomic({
      patient_id: 'pat-e2e-1',
      doctor_id: 'doc-e2e-1',
      appointment_date: pastDateISO(2),
      appointment_time: '10:00',
    });
    assert.equal(res.success, false);
    assert.match(res.error || '', /past/i);
  });

  await test('Role-gating blocks patients from confirming, starting, or completing appointments', async () => {
    assert.deepEqual(getAllowedNextStatuses('scheduled', 'patient'), ['cancelled']);
    const confirmAttempt = await transitionAppointmentStatus(createdAptId, 'confirmed', 'patient', 'pat-e2e-1');
    assert.equal(confirmAttempt.success, false);
    const startAttempt = await transitionAppointmentStatus(createdAptId, 'in_progress', 'patient', 'pat-e2e-1');
    assert.equal(startAttempt.success, false);
    const completeAttempt = await transitionAppointmentStatus(createdAptId, 'completed', 'patient', 'pat-e2e-1');
    assert.equal(completeAttempt.success, false);
  });

  await test('Doctor transitions appointment scheduled -> confirmed -> in_progress -> completed', async () => {
    assert.equal(normalizeAppointmentStatus('pending'), 'scheduled');
    const r1 = await transitionAppointmentStatus(createdAptId, 'confirmed', 'doctor', 'doc-e2e-1');
    assert.equal(r1.success, true);
    assert.equal(r1.appointment?.status, 'confirmed');

    const r2 = await transitionAppointmentStatus(createdAptId, 'in_progress', 'doctor', 'doc-e2e-1');
    assert.equal(r2.success, true);
    assert.equal(r2.appointment?.status, 'in_progress');

    const r3 = await transitionAppointmentStatus(createdAptId, 'completed', 'doctor', 'doc-e2e-1');
    assert.equal(r3.success, true);
    assert.equal(r3.appointment?.status, 'completed');
    assert.ok(r3.appointment?.completed_at);

    // Invalid post-completion transition rejected
    const r4 = await transitionAppointmentStatus(createdAptId, 'confirmed', 'doctor', 'doc-e2e-1');
    assert.equal(r4.success, false);
  });

  await test('Patient can cancel their own scheduled appointment and frees slot for re-booking', async () => {
    const b1 = await bookAppointmentAtomic({
      patient_id: 'pat-e2e-3',
      doctor_id: 'doc-e2e-2',
      appointment_date: targetDate,
      appointment_time: '15:00',
    });
    assert.equal(b1.success, true);

    const otherCancel = await transitionAppointmentStatus(b1.appointment!.id, 'cancelled', 'patient', 'pat-other');
    assert.equal(otherCancel.success, false);

    const ownerCancel = await transitionAppointmentStatus(b1.appointment!.id, 'cancelled', 'patient', 'pat-e2e-3');
    assert.equal(ownerCancel.success, true);
    assert.equal(ownerCancel.appointment?.status, 'cancelled');

    const rebook = await bookAppointmentAtomic({
      patient_id: 'pat-e2e-4',
      doctor_id: 'doc-e2e-2',
      appointment_date: targetDate,
      appointment_time: '15:00',
    });
    assert.equal(rebook.success, true);
  });

  // 3. Partner Service (Lab Requisitions)
  console.log('\n[3/6] Testing Partner Service (lab requisition -> report upload -> medical_reports & notification)...');
  let reqId = '';

  await test('Doctor creates lab requisition and lab tech advances status', () => {
    const req = partnerService.createRequisition({
      patientId: 'pat-lab-99',
      patientName: 'Meera Nair',
      referringDoctorId: 'doc-lab-7',
      referringDoctorName: 'Dr. Vikram Mehta',
      testName: 'HbA1c & Lipid Profile',
      urgency: 'urgent',
    });
    assert.ok(req.id);
    assert.equal(req.status, 'pending');
    reqId = req.id;

    const updated = partnerService.updateRequisitionStatus(reqId, 'sample_collected');
    assert.equal(updated?.status, 'sample_collected');
    assert.ok(updated?.sampleCollectedAt);
  });

  await test('Lab tech uploads report -> auto-publishes to medical_reports cache & doctor notification', () => {
    const completed = partnerService.uploadDiagnosticReport(
      reqId,
      [{ name: 'HbA1c', value: '6.4', unit: '%', referenceRange: '< 5.7', status: 'high' }],
      'Borderline glycemic control.',
      { fileUrl: 'https://storage.example/lab/hba1c.pdf', fileName: 'hba1c.pdf', fileId: 'rep-e2e-1' }
    );
    assert.equal(completed.status, 'completed');
    assert.equal(completed.reportId, 'rep-e2e-1');

    const cachedReports = JSON.parse(localStorage.getItem('olmera_reports_cache') || '[]');
    const published = cachedReports.find((r: any) => r.id === 'rep-e2e-1');
    assert.ok(published);
    assert.equal(published.patient_id, 'pat-lab-99');
    assert.equal(published.uploaded_by_role, 'lab_technician');

    const notifs = JSON.parse(localStorage.getItem('olmera_lab_notifications') || '[]');
    const docNotif = notifs.find((n: any) => n.requisition_id === reqId);
    assert.ok(docNotif);
    assert.equal(docNotif.recipient_id, 'doc-lab-7');
  });

  await test('uploadDiagnosticReport throws on invalid requisition ID (no patient_test_01 fallback)', () => {
    assert.throws(
      () => partnerService.uploadDiagnosticReport('req-nonexistent-999', [], 'Should fail'),
      /not found/i
    );
  });

  // 4. Pharmacy Order Service
  console.log('\n[4/6] Testing Pharmacy Order Service (creation, transitions, OTP, document attachment)...');
  await test('Create delivery order, transition fulfillment statuses, and attach pharmacy documents', () => {
    const order = pharmacyOrderService.createOrder({
      patientId: 'pat-pharma-1',
      patientName: 'Rohan Das',
      patientPhone: '+91 98765 00001',
      fulfillmentType: 'home_delivery',
      items: [{ medicationName: 'Atorvastatin 10mg', dosage: '1 tab at night', quantity: 30, unitPrice: 12 }],
      deliveryAddress: { street: '12 MG Road', city: 'Hyderabad', postalCode: '500001' },
    });
    assert.equal(order.status, 'order_placed');
    assert.equal(order.subtotal, 360);
    assert.equal(order.deliveryFee, 50);

    const verified = pharmacyOrderService.updateOrderStatus(order.id, 'verified_by_pharmacist');
    assert.equal(verified?.status, 'verified_by_pharmacist');

    const dispatched = pharmacyOrderService.updateOrderStatus(order.id, 'out_for_delivery', {
      courierPartner: 'Olmera Fleet',
      trackingId: 'TRK-E2E-1',
    });
    assert.equal(dispatched?.status, 'out_for_delivery');
    assert.equal(dispatched?.courierTracking?.trackingId, 'TRK-E2E-1');

    const delivered = pharmacyOrderService.updateOrderStatus(order.id, 'delivered');
    assert.equal(delivered?.status, 'delivered');

    const withDoc = pharmacyOrderService.attachOrderDocument(order.id, {
      title: 'Tax Invoice',
      fileName: 'invoice.pdf',
      fileUrl: 'https://storage.example/pharmacy/invoice.pdf',
      docType: 'invoice',
      uploadedBy: 'pharm-1',
    });
    assert.equal(withDoc?.documents?.length, 1);
    assert.equal(withDoc?.documents?.[0].docType, 'invoice');
  });

  await test('Create pickup order and verify 6-digit pickup OTP', () => {
    const pickupOrder = pharmacyOrderService.createOrder({
      patientId: 'pat-pharma-2',
      patientName: 'Sita Devi',
      patientPhone: '+91 98765 00002',
      fulfillmentType: 'pharmacy_pickup',
      items: [{ medicationName: 'Paracetamol 500mg', dosage: 'SOS', quantity: 10, unitPrice: 5 }],
    });
    assert.equal(pickupOrder.status, 'ready_for_pickup');
    assert.ok(pickupOrder.pickupOtp && pickupOrder.pickupOtp.length === 6);

    assert.equal(pharmacyOrderService.verifyPickupOtp(pickupOrder.id, '000000'), false);
    assert.equal(pharmacyOrderService.verifyPickupOtp(pickupOrder.id, pickupOrder.pickupOtp!), true);
    assert.equal(pharmacyOrderService.getOrderById(pickupOrder.id)?.status, 'fulfilled');
  });

  // 5. RBAC
  console.log('\n[5/6] Testing RBAC (lab_technician & pharmacist permissions)...');
  await test('lab_technician has lab:read, lab:create_upload, reports:clinical and lacks pharmacy/admin perms', () => {
    const labRole = HOSPITAL_ROLES.lab_technician;
    assert.ok(labRole);
    assert.equal(hasHospitalPermission('lab_technician', 'lab:read'), true);
    assert.equal(hasHospitalPermission('lab_technician', 'lab:create_upload'), true);
    assert.equal(hasHospitalPermission('lab_technician', 'reports:clinical'), true);
    assert.equal(hasHospitalPermission('lab_technician', 'pharmacy:fulfill'), false);
    assert.equal(hasHospitalPermission('lab_technician', 'admin:manage_permissions'), false);
  });

  await test('pharmacist has pharmacy:read, pharmacy:fulfill, pharmacy:upload and lacks lab/admin perms', () => {
    const pharmRole = HOSPITAL_ROLES.pharmacist;
    assert.ok(pharmRole);
    assert.equal(hasHospitalPermission('pharmacist', 'pharmacy:read'), true);
    assert.equal(hasHospitalPermission('pharmacist', 'pharmacy:fulfill'), true);
    assert.equal(hasHospitalPermission('pharmacist', 'pharmacy:upload'), true);
    assert.equal(hasHospitalPermission('pharmacist', 'lab:create_upload'), false);
    assert.equal(hasHospitalPermission('pharmacist', 'admin:manage_permissions'), false);
  });

  // 6. API Handlers
  console.log('\n[6/6] Testing API Handlers (CSRF, auth, fee validation, rate-limit fallback)...');
  const csrfToken = 'e2e_csrf_token_1234567890abcdef';
  const csrfHeaders = {
    'x-csrf-token': csrfToken,
    cookie: `olmera_csrf=${csrfToken}`,
    origin: 'http://localhost:5173',
  };

  await test('api/payments/verify rejects missing CSRF (403)', async () => {
    const res = createMockRes();
    await paymentsVerifyHandler(
      createMockReq({ headers: { origin: 'http://localhost:5173' }, body: { serviceKey: 'general_consultation' } }),
      res
    );
    assert.equal(res.statusCode, 403);
  });

  await test('api/payments/verify rejects pay_at_hospital for teleconsultation (400) & validates fees/coupons (200)', async () => {
    const prevKey = process.env.VITE_FIREBASE_API_KEY;
    delete process.env.VITE_FIREBASE_API_KEY;
    try {
      const badMethodRes = createMockRes();
      await paymentsVerifyHandler(
        createMockReq({
          headers: csrfHeaders,
          body: { serviceKey: 'telemedicine_visit', bookingType: 'tele-consultation', paymentMethod: 'pay_at_hospital' },
        }),
        badMethodRes
      );
      assert.equal(badMethodRes.statusCode, 400);

      const tamperedRes = createMockRes();
      await paymentsVerifyHandler(
        createMockReq({
          headers: csrfHeaders,
          body: { serviceKey: 'general_consultation', claimedBaseAmount: 100 },
        }),
        tamperedRes
      );
      assert.equal(tamperedRes.statusCode, 400);

      const validRes = createMockRes();
      await paymentsVerifyHandler(
        createMockReq({
          headers: csrfHeaders,
          body: { serviceKey: 'general_consultation', claimedBaseAmount: 1200, couponCode: 'OLMERA10' },
        }),
        validRes
      );
      assert.equal(validRes.statusCode, 200);
      assert.equal(validRes.body?.valid, true);
      assert.equal(validRes.body?.discountAmount, 120);
      assert.equal(validRes.body?.platformFee, 45);
      assert.equal(validRes.body?.totalDue, 1125);
    } finally {
      if (prevKey !== undefined) process.env.VITE_FIREBASE_API_KEY = prevKey;
    }
  });

  await test('api/payments/verify enforces 401 when VITE_FIREBASE_API_KEY is configured and token is missing', async () => {
    const prevKey = process.env.VITE_FIREBASE_API_KEY;
    process.env.VITE_FIREBASE_API_KEY = 'AIzaSyRealConfiguredKeyTest123456';
    try {
      const res = createMockRes();
      await paymentsVerifyHandler(
        createMockReq({ headers: csrfHeaders, body: { serviceKey: 'general_consultation' } }),
        res
      );
      assert.equal(res.statusCode, 401);
    } finally {
      if (prevKey === undefined) delete process.env.VITE_FIREBASE_API_KEY;
      else process.env.VITE_FIREBASE_API_KEY = prevKey;
    }
  });

  await test('api/llm rejects disallowed origin & invalid CSRF (403) and rate-limit degrades gracefully in-memory', async () => {
    const badOriginRes = createMockRes();
    await llmHandler(createMockReq({ headers: { origin: 'https://evil.example.com' } }), badOriginRes);
    assert.equal(badOriginRes.statusCode, 403);

    const badCsrfRes = createMockRes();
    await llmHandler(createMockReq({ headers: { origin: 'http://localhost:5173' } }), badCsrfRes);
    assert.equal(badCsrfRes.statusCode, 403);

    const r1 = await checkPersistentRateLimit('10.0.0.99', 'e2e_fallback', undefined, 2, 60_000);
    const r2 = await checkPersistentRateLimit('10.0.0.99', 'e2e_fallback', undefined, 2, 60_000);
    const r3 = await checkPersistentRateLimit('10.0.0.99', 'e2e_fallback', undefined, 2, 60_000);
    assert.equal(r1.limited, false);
    assert.equal(r2.limited, false);
    assert.equal(r3.limited, true);
  });

  await test('api/auth/rate-limit validates CSRF (403), action (400), and enforces login limit (429)', async () => {
    const badCsrfRes = createMockRes();
    await authRateLimitHandler(createMockReq({ headers: { origin: 'http://localhost:5173' } }), badCsrfRes);
    assert.equal(badCsrfRes.statusCode, 403);

    const badActionRes = createMockRes();
    await authRateLimitHandler(
      createMockReq({ headers: csrfHeaders, body: { action: 'unknown_action' } }),
      badActionRes
    );
    assert.equal(badActionRes.statusCode, 400);

    for (let i = 0; i < 8; i++) {
      const okRes = createMockRes();
      await authRateLimitHandler(
        createMockReq({
          headers: csrfHeaders,
          ip: '192.168.10.55',
          body: { action: 'login', identifier: 'e2e-user@olmera.health' },
        }),
        okRes
      );
      assert.equal(okRes.statusCode, 200);
      assert.equal(okRes.body?.allowed, true);
    }

    const blockedRes = createMockRes();
    await authRateLimitHandler(
      createMockReq({
        headers: csrfHeaders,
        ip: '192.168.10.55',
        body: { action: 'login', identifier: 'e2e-user@olmera.health' },
      }),
      blockedRes
    );
    assert.equal(blockedRes.statusCode, 429);
    assert.equal(blockedRes.body?.allowed, false);
  });

  await test('api/ai/summarize enforces CSRF (403), patientId (400), and doctor auth (401)', async () => {
    const badCsrfRes = createMockRes();
    await aiSummarizeHandler(createMockReq({ headers: { origin: 'http://localhost:5173' } }), badCsrfRes);
    assert.equal(badCsrfRes.statusCode, 403);

    const noPatientRes = createMockRes();
    await aiSummarizeHandler(createMockReq({ headers: csrfHeaders, body: {} }), noPatientRes);
    assert.equal(noPatientRes.statusCode, 400);

    const unauthRes = createMockRes();
    await aiSummarizeHandler(
      createMockReq({ headers: csrfHeaders, body: { patientId: 'pat-1' } }),
      unauthRes
    );
    assert.equal(unauthRes.statusCode, 401);
  });

  // 7. Integrated Lab, Pharmacy, Audit Trail & Role-Aware Notification Workflows
  console.log('\n[7/7] Testing Integrated Lab/Pharmacy Audit Trails & Role-Aware Notifications...');
  await test('Lab requisition acceptance & completion maintain auditTrail and notify doctor & patient', async () => {
    const { notificationService } = await import('../notifications/notificationService');
    const req = partnerService.createRequisition({
      patientId: 'pat-int-1',
      patientName: 'Ananya Verma',
      referringDoctorId: 'doc-int-1',
      referringDoctorName: 'Dr. Suresh',
      testName: 'Lipid Profile & HbA1c',
      urgency: 'urgent',
    });
    assert.equal(req.auditTrail?.length, 1);
    assert.equal(req.auditTrail?.[0].status, 'pending');

    const accepted = partnerService.updateRequisitionStatus(req.id, 'accepted', {
      actorId: 'lab-int-1',
      actorRole: 'lab_technician',
      actorName: 'Lab Staff 1',
    });
    assert.equal(accepted?.status, 'accepted');
    assert.equal(accepted?.auditTrail?.length, 2);

    const completed = partnerService.uploadDiagnosticReport(
      req.id,
      [{ name: 'HbA1c', value: '5.8', unit: '%', referenceRange: '< 5.7', status: 'high' }],
      'Mildly elevated HbA1c.'
    );
    assert.equal(completed.status, 'completed');
    assert.equal(completed.auditTrail?.length, 3);

    const docNotifs = notificationService.getNotificationsForUser('doc-int-1', 'doctor');
    const patNotifs = notificationService.getNotificationsForUser('pat-int-1', 'patient');
    const labNotifs = notificationService.getNotificationsForUser('lab-int-1', 'lab_technician');
    assert.ok(labNotifs.some((n) => n.event === 'lab_request_submitted' && n.referenceId === req.id));
    assert.ok(docNotifs.some((n) => n.event === 'lab_report_uploaded' && n.referenceId === req.id));
    assert.ok(patNotifs.some((n) => n.event === 'lab_report_uploaded' && n.referenceId === req.id));
  });

  await test('Pharmacy in-hospital collection, availability check, and ready_for_collection notifications', async () => {
    const { notificationService } = await import('../notifications/notificationService');
    const order = pharmacyOrderService.createOrder({
      patientId: 'pat-int-2',
      patientName: 'Karthik Rao',
      patientPhone: '+91 90000 11111',
      prescribingDoctorId: 'doc-int-2',
      prescribingDoctorName: 'Dr. Abhilash',
      fulfillmentType: 'in_hospital_collection',
      initialStatus: 'pending',
      items: [
        { medicationName: 'Azithromycin 500mg', dosage: '1-0-0', quantity: 5, unitPrice: 40 },
        { medicationName: 'Paracetamol 650mg', dosage: '1-0-1', quantity: 10, unitPrice: 10 },
      ],
    });
    assert.equal(order.status, 'pending');
    assert.equal(order.fulfillmentType, 'in_hospital_collection');
    assert.equal(order.fulfillmentHistory?.length, 1);

    const avail = pharmacyOrderService.updateMedicineAvailability(order.id, {
      0: 'unavailable',
      1: 'available',
    }, 'Azithromycin out of stock; substitute suggested.');
    assert.equal(avail?.availabilityStatus, 'partially_available');

    const docNotifs = notificationService.getNotificationsForUser('doc-int-2', 'doctor');
    assert.ok(docNotifs.some((n) => n.event === 'pharmacy_medicine_unavailable' && n.referenceId === order.id));

    const ready = pharmacyOrderService.updateOrderStatus(order.id, 'ready_for_collection');
    assert.equal(ready?.status, 'ready_for_collection');
    const patNotifs = notificationService.getNotificationsForUser('pat-int-2', 'patient');
    assert.ok(patNotifs.some((n) => n.event === 'pharmacy_ready_for_collection' && n.referenceId === order.id));
  });

  // =========================================================================
  // 8. Homepage Lab Staff & Pharmacy Login Buttons + Role Routing
  // =========================================================================
  console.log('\n[8/8] Testing Homepage Lab Staff & Pharmacy Role-Specific Login Buttons...');

  await test('LandingPage exposes accessible Lab Staff Login & Pharmacy Login buttons routed to Auth', async () => {
    const root = process.cwd();
    const landingSrc = fs.readFileSync(path.join(root, 'src', 'components', 'LandingPage.tsx'), 'utf8');
    const appSrc = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');
    const authSrc = fs.readFileSync(path.join(root, 'src', 'components', 'Auth.tsx'), 'utf8');

    assert.ok(landingSrc.includes("onOpenAuth('lab_technician')"), 'Homepage triggers lab_technician role login');
    assert.ok(landingSrc.includes("onOpenAuth('pharmacist')"), 'Homepage triggers pharmacist role login');
    assert.ok(landingSrc.includes('Lab Staff Login'), 'Lab Staff Login label present on homepage');
    assert.ok(landingSrc.includes('Pharmacy Login'), 'Pharmacy Login label present on homepage');
    assert.ok(landingSrc.includes('data-testid="lab-staff-login-btn"'), 'Lab Staff Login button has test id');
    assert.ok(landingSrc.includes('data-testid="pharmacy-login-btn"'), 'Pharmacy Login button has test id');
    assert.ok(landingSrc.includes('focus-visible:ring-2'), 'Buttons include accessible focus-visible ring');
    assert.ok(landingSrc.includes('grid-cols-1 sm:grid-cols-2'), 'Partner login grid adapts responsively');

    assert.ok(appSrc.includes("if (path.startsWith('/lab')) return 'lab_technician';"), 'App routes /lab* to lab_technician');
    assert.ok(appSrc.includes("if (path.startsWith('/pharmacy')) return 'pharmacist';"), 'App routes /pharmacy* to pharmacist');
    assert.ok(authSrc.includes('setRole(initialRole);'), 'Auth syncs initialRole prop into role state');
  });

  // =========================================================================
  // 9. Lab Management: Multi-Test Orders, Lab Search/Assignment & Portal Fixes
  // =========================================================================
  console.log('\n[9/9] Testing Lab Management (Multi-Test Deduplication, Lab Search/Assignment, Patient List & Notification Banner)...');

  await test('partnerService.createRequisition supports multiple tests, deduplicates case-insensitively, and retrieves per-patient history', () => {
    const multiReq = partnerService.createRequisition({
      patientId: 'pat-multi-101',
      patientName: 'Ananya Sharma',
      referringDoctorId: 'doc-101',
      referringDoctorName: 'Dr. Abhilash',
      testName: 'HbA1c',
      testNames: ['Complete Blood Picture (CBC)', 'HbA1c', 'hba1c', 'Lipid Profile', 'LIPID PROFILE'],
      urgency: 'urgent',
    });

    assert.ok(multiReq.id);
    assert.deepEqual(multiReq.testNames, ['Complete Blood Picture (CBC)', 'HbA1c', 'Lipid Profile']);
    assert.equal(multiReq.testName, 'Complete Blood Picture (CBC), HbA1c, Lipid Profile');

    const history = partnerService.getRequisitionsForPatient('pat-multi-101');
    assert.ok(history.some((r) => r.id === multiReq.id));
  });

  await test('partnerService.searchDiagnosticLabs searches by name, ID, and location and assignRequisitionToLab assigns facility', () => {
    const allLabs = partnerService.searchDiagnosticLabs('');
    assert.ok(allLabs.length >= 3, 'Should return accredited diagnostic lab facilities');

    const byId = partnerService.searchDiagnosticLabs('lab-center-vijaya');
    assert.ok(byId.some((l) => l.id === 'lab-center-vijaya'), 'Search by facility ID matches');

    const byName = partnerService.searchDiagnosticLabs('Lucid');
    assert.ok(byName.some((l) => l.name.includes('Lucid')), 'Search by facility name matches');

    const byLocation = partnerService.searchDiagnosticLabs('Central District');
    assert.ok(byLocation.length >= 2, 'Search by city/district location matches');

    const targetLab = byId[0] || allLabs[0];
    const req = partnerService.createRequisition({
      patientId: 'pat-lab-assign-1',
      patientName: 'Rohan Verma',
      referringDoctorId: 'doc-101',
      referringDoctorName: 'Dr. Abhilash',
      testNames: ['Thyroid Profile (TSH, T3, T4)', 'Vitamin D'],
    });
    const assigned = partnerService.assignRequisitionToLab(req.id, targetLab, 'Dr. Abhilash');
    assert.ok(assigned);
    assert.equal(assigned?.assignedLabId, targetLab.id);
    assert.equal(assigned?.assignedLabName, targetLab.name);
    assert.ok(assigned?.assignedLabLocation);

    const patientOrders = partnerService.getRequisitionsForPatient('pat-lab-assign-1');
    assert.equal(patientOrders[0]?.assignedLabId, targetLab.id);
  });

  await test('PrescriptionsPage, DoctorPortal, and OrderLabTestModal fix patient dropdown, multi-test UI, lab assignment, and banner positioning', () => {
    const root = process.cwd();
    const modalSrc = fs.readFileSync(path.join(root, 'src', 'components', 'clinical', 'OrderLabTestModal.tsx'), 'utf8');
    const prescSrc = fs.readFileSync(path.join(root, 'src', 'components', 'PrescriptionsPage.tsx'), 'utf8');
    const portalSrc = fs.readFileSync(path.join(root, 'src', 'components', 'DoctorPortal.tsx'), 'utf8');

    assert.ok(modalSrc.includes('data-testid="lab-patient-select"'), 'Patient selector test id present');
    assert.ok(modalSrc.includes('data-testid="lab-bulk-panel-btn"'), 'Bulk panel button present');
    assert.ok(modalSrc.includes('data-testid="lab-custom-test-input"'), 'Custom test input present');
    assert.ok(modalSrc.includes('data-testid="lab-facility-search"'), 'Lab search input present');
    assert.ok(modalSrc.includes('data-testid="lab-facility-option"'), 'Lab facility option present');
    assert.ok(modalSrc.includes('data-testid="ordered-tests-history"'), 'Ordered tests history section present');

    assert.ok(prescSrc.includes("collection(db, 'patients')"), 'PrescriptionsPage fetches patients collection');
    assert.ok(prescSrc.includes('masterAdminService.getPatients()'), 'PrescriptionsPage merges masterAdminService patients fallback');
    assert.ok(prescSrc.includes('<OrderLabTestModal'), 'PrescriptionsPage uses OrderLabTestModal');

    assert.ok(portalSrc.includes('data-testid="completed-lab-ready-banner"'), 'DoctorPortal renders inline completed lab banner');
    assert.ok(!portalSrc.includes('fixed bottom-6 left-6 z-40'), 'DoctorPortal no longer uses clipped fixed bottom-left banner');
    assert.ok(portalSrc.includes('<OrderLabTestModal'), 'DoctorPortal uses OrderLabTestModal');
  });

  console.log('\n======================================================');
  console.log(`  E2E WORKFLOW TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('======================================================\n');

  if (failed > 0) {
    process.exitCode = 1;
  }
}

runAll();
