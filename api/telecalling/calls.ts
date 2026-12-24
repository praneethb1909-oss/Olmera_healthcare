/**
 * Olmera Healthcare - Secure Number-Masked Doctor-Patient Calling API
 *
 * - Enforces confirmed appointment status + configurable pre/post-appointment grace window.
 * - Blocks calling for doctors without a verified phone number.
 * - Allocates disposable virtual numbers from the configured pool (with automatic recycling).
 * - Resolves encrypted phone numbers exclusively on the backend; never exposes raw numbers.
 * - Supports Patient Call, Doctor Call Back, Hold/Resume, End, Network Reconnect, & Post-Call Notes.
 */

import * as crypto from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import {
  decryptPhoneNumber,
  encryptPhoneNumber,
  maskPhoneNumber,
  recordKmsKeyMetadata,
} from '../../lib/telecalling/cryptoKms.js';
import {
  CanonicalCallStatus,
  getConfiguredVirtualNumberPool,
  initiateMaskedBridgeCall,
  updateActiveProviderCall,
} from '../../lib/telecalling/telephonyProvider.js';
import {
  applyTelecallingCors,
  ensureFirebaseAdmin,
  sendRedactedJson,
  validateMobileNumber,
  verifyBearerUser,
  writeTelephonyAuditLog,
} from '../../lib/telecalling/serverAuth.js';

const PRE_GRACE_MINUTES = Math.max(
  0,
  Number(process.env.TELEPHONY_PRE_GRACE_MINUTES || 10)
);
const POST_GRACE_MINUTES = Math.max(
  0,
  Number(process.env.TELEPHONY_POST_GRACE_MINUTES || 15)
);
const DEFAULT_SLOT_MINUTES = 30;
const DEFAULT_MAX_CALL_SECONDS = Math.min(
  3600,
  Math.max(300, Number(process.env.TELEPHONY_MAX_CALL_SECONDS || 1800))
);

export interface AppointmentWindowEvaluation {
  allowed: boolean;
  reason?: string;
  windowStartMs: number;
  windowEndMs: number;
}

export function evaluateAppointmentCallWindow(
  appointment: Record<string, any>,
  nowMs = Date.now(),
  preGraceMin = PRE_GRACE_MINUTES,
  postGraceMin = POST_GRACE_MINUTES
): AppointmentWindowEvaluation {
  const status = String(appointment.status || '').toLowerCase();
  if (!['confirmed', 'scheduled', 'in-progress', 'active'].includes(status)) {
    return {
      allowed: false,
      reason: `Calling is only available for confirmed appointments (current status: ${appointment.status || 'unknown'}).`,
      windowStartMs: 0,
      windowEndMs: 0,
    };
  }

  let startMs: number;
  if (appointment.startTimestamp) {
    startMs = new Date(appointment.startTimestamp).getTime();
  } else if (appointment.date && appointment.time) {
    const parsed = new Date(`${appointment.date} ${appointment.time}`).getTime();
    startMs = Number.isNaN(parsed) ? Date.parse(`${appointment.date}T09:00:00`) : parsed;
  } else if (appointment.date) {
    startMs = Date.parse(`${appointment.date}T09:00:00`);
  } else {
    return {
      allowed: false,
      reason: 'Appointment schedule timestamp is missing.',
      windowStartMs: 0,
      windowEndMs: 0,
    };
  }

  if (Number.isNaN(startMs)) {
    return {
      allowed: false,
      reason: 'Appointment schedule time could not be parsed.',
      windowStartMs: 0,
      windowEndMs: 0,
    };
  }

  const endMs = appointment.endTimestamp
    ? new Date(appointment.endTimestamp).getTime()
    : startMs + Number(appointment.durationMinutes || DEFAULT_SLOT_MINUTES) * 60_000;

  const windowStartMs = startMs - preGraceMin * 60_000;
  const windowEndMs = endMs + postGraceMin * 60_000;

  if (nowMs < windowStartMs) {
    return {
      allowed: false,
      reason: `Call window opens ${preGraceMin} minutes before the scheduled appointment start.`,
      windowStartMs,
      windowEndMs,
    };
  }

  if (nowMs > windowEndMs) {
    return {
      allowed: false,
      reason: `The appointment call window (including ${postGraceMin}-minute grace period) has expired.`,
      windowStartMs,
      windowEndMs,
    };
  }

  return { allowed: true, windowStartMs, windowEndMs };
}

export class NoAvailableVirtualNumbersError extends Error {
  constructor(message = 'No available virtual numbers in the calling pool right now. Please try again shortly.') {
    super(message);
    this.name = 'NoAvailableVirtualNumbersError';
  }
}

/**
 * Opaque, deterministic document ID for a pool number. The doc ID is a one-way hash so
 * the raw bridge number never has to be persisted on client-readable documents
 * (e.g. `telephony_calls`) just to reference its lease.
 */
function virtualNumberDocId(e164: string): string {
  return `vn_${crypto.createHash('sha256').update(e164).digest('hex').slice(0, 24)}`;
}

export async function allocateVirtualNumber(
  db: ReturnType<typeof getFirestore>,
  appointmentId: string,
  windowEndMs: number
): Promise<{ virtualNumber: string; virtualNumberMasked: string; virtualNumberId: string }> {
  const pool = getConfiguredVirtualNumberPool();
  const poolCol = db.collection('telephony_virtual_numbers');

  // Atomically reserve a pool number. Every candidate document is read (by ID) inside the
  // transaction so concurrent allocations conflict and retry instead of racing to lease
  // the same virtual number — previously a non-transactional read-then-write.
  const available = await db.runTransaction(async tx => {
    const now = Date.now();
    const busyNumbers = new Set<string>();
    const expiredNumbers: string[] = [];

    for (const num of pool) {
      const snap = await tx.get(poolCol.doc(virtualNumberDocId(num)));
      if (!snap.exists) continue;
      const data = snap.data() || {};
      if (data.inUse === true) {
        if (Number(data.leaseExpiresAt || 0) <= now) {
          expiredNumbers.push(num);
        } else {
          busyNumbers.add(num);
        }
      }
    }

    const next = pool.find(num => !busyNumbers.has(num));
    if (!next) {
      throw new NoAvailableVirtualNumbersError();
    }

    // All reads are complete — release expired leases, then reserve the number.
    for (const num of expiredNumbers) {
      tx.set(
        poolCol.doc(virtualNumberDocId(num)),
        {
          inUse: false,
          appointmentId: null,
          callId: null,
          recycledAt: new Date(now).toISOString(),
        },
        { merge: true }
      );
    }

    tx.set(poolCol.doc(virtualNumberDocId(next)), {
      virtualNumber: next,
      virtualNumberMasked: maskPhoneNumber(next),
      inUse: true,
      appointmentId,
      leaseExpiresAt: windowEndMs,
      allocatedAt: new Date(now).toISOString(),
    });

    return next;
  });

  return {
    virtualNumber: available,
    virtualNumberMasked: maskPhoneNumber(available),
    virtualNumberId: virtualNumberDocId(available),
  };
}

export async function recycleVirtualNumber(
  db: ReturnType<typeof getFirestore>,
  virtualNumberId?: string
): Promise<void> {
  // Address the exact lease document by ID. The masked value (`+91 ••••••3210`) is not
  // unique — several pool numbers share the same last four digits — so querying by it
  // could release an unrelated, still-active number.
  if (!virtualNumberId) return;
  try {
    await db.collection('telephony_virtual_numbers').doc(virtualNumberId).set(
      {
        inUse: false,
        appointmentId: null,
        callId: null,
        recycledAt: new Date().toISOString(),
      },
      { merge: true }
    );
  } catch (err) {
    console.error('[TelephonyPool] Failed to recycle virtual number:', err);
  }
}

async function resolvePartyPhoneE164(
  db: ReturnType<typeof getFirestore>,
  uid: string,
  role: 'doctor' | 'patient'
): Promise<string | null> {
  const contactSnap = await db.collection('telephony_private_contacts').doc(uid).get();
  if (contactSnap.exists) {
    const data = contactSnap.data()!;
    if (role === 'doctor' && !data.verified) {
      return null;
    }
    if (data.encryptedPhone) {
      return decryptPhoneNumber(data.encryptedPhone);
    }
  }

  if (role === 'patient') {
    const patientSnap = await db.collection('patients').doc(uid).get();
    const raw =
      patientSnap.data()?.phone ||
      patientSnap.data()?.phoneNumber ||
      patientSnap.data()?.contact;
    if (raw) {
      const validated = validateMobileNumber(String(raw));
      if (validated.valid && validated.e164) {
        const encrypted = encryptPhoneNumber(validated.e164);
        await recordKmsKeyMetadata(uid, encrypted.keyId);
        await db.collection('telephony_private_contacts').doc(uid).set({
          uid,
          role: 'patient',
          encryptedPhone: encrypted,
          maskedLabel: maskPhoneNumber(validated.e164),
          carrierHint: validated.carrierHint || null,
          verified: true,
          updatedAt: new Date().toISOString(),
        });
        return validated.e164;
      }
    }
  }

  return null;
}

export default async function handler(req: any, res: any): Promise<void> {
  if (applyTelecallingCors(req, res)) return;

  const user = await verifyBearerUser(req);
  if (!user) {
    sendRedactedJson(res, 401, { error: 'Authentication required.' });
    return;
  }

  ensureFirebaseAdmin();
  const db = getFirestore();

  if (req.method === 'GET') {
    const appointmentId = String(req.query?.appointmentId || '').trim();
    if (!appointmentId) {
      sendRedactedJson(res, 400, { error: 'appointmentId is required.' });
      return;
    }

    const apptSnap = await db.collection('appointments').doc(appointmentId).get();
    if (!apptSnap.exists) {
      sendRedactedJson(res, 404, { error: 'Appointment not found.' });
      return;
    }
    const appt = apptSnap.data()!;
    if (appt.patient_id !== user.uid && appt.doctor_id !== user.uid) {
      sendRedactedJson(res, 403, { error: 'Access denied for this appointment.' });
      return;
    }

    const callsSnap = await db
      .collection('telephony_calls')
      .where('appointmentId', '==', appointmentId)
      .orderBy('createdAt', 'desc')
      .limit(10)
      .get();

    sendRedactedJson(res, 200, {
      calls: callsSnap.docs.map(d => ({ id: d.id, ...d.data() })),
    });
    return;
  }

  if (req.method !== 'POST') {
    sendRedactedJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const action = String(body.action || 'initiate');
  const appointmentId = String(body.appointmentId || '').trim();

  if (!appointmentId) {
    sendRedactedJson(res, 400, { error: 'appointmentId is required.' });
    return;
  }

  const apptRef = db.collection('appointments').doc(appointmentId);
  const apptSnap = await apptRef.get();
  if (!apptSnap.exists) {
    sendRedactedJson(res, 404, { error: 'Appointment not found.' });
    return;
  }

  const appt = apptSnap.data()!;
  const isPatient = appt.patient_id === user.uid;
  const isDoctor = appt.doctor_id === user.uid;
  if (!isPatient && !isDoctor) {
    sendRedactedJson(res, 403, { error: 'You are not a participant in this appointment.' });
    return;
  }

  const callerRole: 'patient' | 'doctor' = isDoctor ? 'doctor' : 'patient';

  if (action === 'initiate' || action === 'reconnect') {
    const windowCheck = evaluateAppointmentCallWindow(appt);
    if (!windowCheck.allowed) {
      await writeTelephonyAuditLog({
        eventType: 'call_blocked_outside_window',
        actorUid: user.uid,
        actorRole: callerRole,
        appointmentId,
        status: 'blocked',
        metadata: { reason: windowCheck.reason },
      });
      sendRedactedJson(res, 403, { error: windowCheck.reason });
      return;
    }

    const doctorPhone = await resolvePartyPhoneE164(db, appt.doctor_id, 'doctor');
    if (!doctorPhone) {
      sendRedactedJson(res, 403, {
        error: isDoctor
          ? 'Please verify your mobile number in the Doctor Portal before placing calls.'
          : 'The consulting doctor has not completed mobile number verification yet.',
        requiresDoctorPhoneVerification: true,
      });
      return;
    }

    const patientPhone = await resolvePartyPhoneE164(db, appt.patient_id, 'patient');
    if (!patientPhone) {
      sendRedactedJson(res, 400, {
        error: 'Patient verified contact number is unavailable for PSTN bridging.',
      });
      return;
    }

    const durationLimitSeconds = Math.min(
      DEFAULT_MAX_CALL_SECONDS,
      Math.max(300, Number(body.maxDurationSeconds || DEFAULT_MAX_CALL_SECONDS))
    );

    const callId = `call_${crypto.randomBytes(8).toString('hex')}`;
    let virtualNumber: string;
    let virtualNumberMasked: string;
    let virtualNumberId: string;
    try {
      const allocation = await allocateVirtualNumber(
        db,
        appointmentId,
        windowCheck.windowEndMs
      );
      virtualNumber = allocation.virtualNumber;
      virtualNumberMasked = allocation.virtualNumberMasked;
      virtualNumberId = allocation.virtualNumberId;
    } catch (err) {
      if (err instanceof NoAvailableVirtualNumbersError) {
        sendRedactedJson(res, 503, { error: err.message });
        return;
      }
      throw err;
    }

    const baseUrl =
      process.env.PUBLIC_APP_URL ||
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'https://olmera.health');

    const bridgeResult = await initiateMaskedBridgeCall({
      fromVirtualNumber: virtualNumber,
      initiatorPhoneE164: isDoctor ? doctorPhone : patientPhone,
      recipientPhoneE164: isDoctor ? patientPhone : doctorPhone,
      maxDurationSeconds: durationLimitSeconds,
      statusCallbackUrl: `${baseUrl}/api/telecalling/webhook`,
      callId,
    });

    const nowIso = new Date().toISOString();
    const callRecord = {
      callId,
      appointmentId,
      hospital_id: appt.hospital_id || null,
      patient_id: appt.patient_id,
      doctor_id: appt.doctor_id,
      initiatedByRole: callerRole,
      virtualNumberMasked,
      virtualNumberId,
      status: bridgeResult.status as CanonicalCallStatus,
      provider: bridgeResult.provider,
      providerCallSid: bridgeResult.providerCallSid,
      maxDurationSeconds: durationLimitSeconds,
      isReconnect: action === 'reconnect',
      startedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await db.collection('telephony_calls').doc(callId).set(callRecord);
    await apptRef.set(
      {
        lastCallId: callId,
        lastCallStatus: bridgeResult.status,
        virtualNumberMasked,
        updatedAt: nowIso,
      },
      { merge: true }
    );

    await writeTelephonyAuditLog({
      eventType: action === 'reconnect' ? 'call_reconnected' : 'call_initiated',
      actorUid: user.uid,
      actorRole: callerRole,
      appointmentId,
      callId,
      virtualNumberMasked,
      status: bridgeResult.status,
    });

    sendRedactedJson(res, 200, { call: callRecord });
    return;
  }

  const callId = String(body.callId || appt.lastCallId || '').trim();
  if (!callId) {
    sendRedactedJson(res, 400, { error: 'callId is required for call control.' });
    return;
  }

  const callRef = db.collection('telephony_calls').doc(callId);
  const callSnap = await callRef.get();
  if (!callSnap.exists) {
    sendRedactedJson(res, 404, { error: 'Call session not found.' });
    return;
  }
  const callData = callSnap.data()!;
  const nowIso = new Date().toISOString();

  if (action === 'hold' || action === 'resume' || action === 'end') {
    await updateActiveProviderCall(String(callData.providerCallSid || ''), action);
    const nextStatus: CanonicalCallStatus =
      action === 'hold' ? 'Hold' : action === 'resume' ? 'Ongoing' : 'Completed';

    const updateFields: Record<string, unknown> = {
      status: nextStatus,
      updatedAt: nowIso,
    };
    if (action === 'end') {
      updateFields.endedAt = nowIso;
      if (callData.startedAt) {
        updateFields.durationSeconds = Math.max(
          0,
          Math.round((Date.now() - new Date(callData.startedAt).getTime()) / 1000)
        );
      }
      await recycleVirtualNumber(db, callData.virtualNumberId);
    }

    await callRef.set(updateFields, { merge: true });
    await apptRef.set(
      { lastCallStatus: nextStatus, updatedAt: nowIso },
      { merge: true }
    );

    await writeTelephonyAuditLog({
      eventType: `call_${action}`,
      actorUid: user.uid,
      actorRole: callerRole,
      appointmentId,
      callId,
      virtualNumberMasked: callData.virtualNumberMasked,
      status: nextStatus,
    });

    sendRedactedJson(res, 200, { call: { ...callData, ...updateFields } });
    return;
  }

  if (action === 'save-notes') {
    if (!isDoctor) {
      sendRedactedJson(res, 403, { error: 'Only the attending doctor can save clinical call notes.' });
      return;
    }
    const notes = String(body.notes || '').trim();
    if (!notes) {
      sendRedactedJson(res, 400, { error: 'Clinical note text is required.' });
      return;
    }
    await callRef.set({ clinicalNotes: notes, notesSavedAt: nowIso, updatedAt: nowIso }, { merge: true });
    await apptRef.set({ postCallNotes: notes, updatedAt: nowIso }, { merge: true });
    await writeTelephonyAuditLog({
      eventType: 'call_notes_saved',
      actorUid: user.uid,
      actorRole: 'doctor',
      appointmentId,
      callId,
      virtualNumberMasked: callData.virtualNumberMasked,
      status: callData.status,
    });
    sendRedactedJson(res, 200, { saved: true, callId });
    return;
  }

  sendRedactedJson(res, 400, { error: 'Unsupported call action.' });
}
