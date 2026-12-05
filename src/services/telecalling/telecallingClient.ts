/**
 * Olmera Healthcare - Client Telecalling Service
 *
 * - Real-time mobile number format & carrier validation
 * - Appointment call window calculation (pre/post grace periods)
 * - Authenticated requests to /api/telecalling/doctor-phone & /api/telecalling/calls
 * - Real-time Firestore listener for call status synchronization across portals
 */

import { auth, db } from '../../lib/firebase';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';

export type CanonicalCallStatus =
  | 'Connecting'
  | 'Ringing'
  | 'Ongoing'
  | 'Hold'
  | 'Completed'
  | 'Busy'
  | 'Declined'
  | 'Failed';

export interface DoctorPhoneStatus {
  verified: boolean;
  maskedPhone: string | null;
  carrierHint: string | null;
  verifiedAt: string | null;
  requiresOnboarding: boolean;
}

export interface TelecallSession {
  callId: string;
  appointmentId: string;
  initiatedByRole: 'patient' | 'doctor';
  virtualNumberMasked: string;
  status: CanonicalCallStatus;
  provider?: string;
  maxDurationSeconds: number;
  durationSeconds?: number;
  startedAt: string;
  endedAt?: string;
  updatedAt: string;
  clinicalNotes?: string;
}

export interface ClientMobileValidation {
  valid: boolean;
  formattedE164?: string;
  carrierHint?: string;
  error?: string;
}

export const PRE_CALL_GRACE_MINUTES = 10;
export const POST_CALL_GRACE_MINUTES = 15;

export function validateMobileNumberFormat(rawInput: string): ClientMobileValidation {
  const cleaned = String(rawInput || '').replace(/[\s\-().]/g, '');
  if (!cleaned) {
    return { valid: false, error: 'Enter your mobile number.' };
  }

  let e164 = cleaned;
  if (/^[6-9]\d{9}$/.test(cleaned)) {
    e164 = `+91${cleaned}`;
  } else if (/^91[6-9]\d{9}$/.test(cleaned)) {
    e164 = `+${cleaned}`;
  }

  if (!/^\+[1-9]\d{9,14}$/.test(e164)) {
    return {
      valid: false,
      error: 'Use 10-digit Indian mobile (e.g. 9876543210) or E.164 format (+919876543210).',
    };
  }

  const localDigits = e164.slice(-10);
  if (/^(\d)\1{9}$/.test(localDigits) || localDigits === '1234567890') {
    return { valid: false, error: 'Repeated or sequential test numbers are not permitted.' };
  }

  if (e164.startsWith('+91')) {
    const first = e164[3];
    if (!['6', '7', '8', '9'].includes(first)) {
      return { valid: false, error: 'Indian mobile numbers must start with 6, 7, 8, or 9.' };
    }
    return {
      valid: true,
      formattedE164: e164,
      carrierHint: `IN Mobile Carrier (${first}xxx)`,
    };
  }

  return {
    valid: true,
    formattedE164: e164,
    carrierHint: 'International GSM/LTE Carrier',
  };
}

export interface CallWindowState {
  canCall: boolean;
  phase: 'unconfirmed' | 'before_window' | 'active' | 'expired';
  message: string;
}

export function getAppointmentCallWindowState(
  appointment: {
    status?: string;
    date?: string;
    time?: string;
    startTimestamp?: string;
    endTimestamp?: string;
    durationMinutes?: number;
  },
  nowMs = Date.now()
): CallWindowState {
  const status = String(appointment.status || '').toLowerCase();
  if (!['confirmed', 'scheduled', 'in-progress', 'active'].includes(status)) {
    return {
      canCall: false,
      phase: 'unconfirmed',
      message: 'Calling unlocks once this appointment is confirmed.',
    };
  }

  let startMs = appointment.startTimestamp
    ? new Date(appointment.startTimestamp).getTime()
    : NaN;
  if (Number.isNaN(startMs) && appointment.date && appointment.time) {
    startMs = new Date(`${appointment.date} ${appointment.time}`).getTime();
  }
  if (Number.isNaN(startMs) && appointment.date) {
    startMs = Date.parse(`${appointment.date}T09:00:00`);
  }
  if (Number.isNaN(startMs)) {
    return {
      canCall: false,
      phase: 'unconfirmed',
      message: 'Appointment time unavailable.',
    };
  }

  const endMs = appointment.endTimestamp
    ? new Date(appointment.endTimestamp).getTime()
    : startMs + Number(appointment.durationMinutes || 30) * 60_000;

  const openMs = startMs - PRE_CALL_GRACE_MINUTES * 60_000;
  const closeMs = endMs + POST_CALL_GRACE_MINUTES * 60_000;

  if (nowMs < openMs) {
    const minsUntil = Math.ceil((openMs - nowMs) / 60_000);
    return {
      canCall: false,
      phase: 'before_window',
      message:
        minsUntil > 60
          ? `Call opens ${PRE_CALL_GRACE_MINUTES} min before your slot.`
          : `Call opens in ${minsUntil} min (${PRE_CALL_GRACE_MINUTES}-min pre-slot window).`,
    };
  }

  if (nowMs > closeMs) {
    return {
      canCall: false,
      phase: 'expired',
      message: 'Appointment call window has ended.',
    };
  }

  return {
    canCall: true,
    phase: 'active',
    message: 'Call window active (number-masked PSTN bridge ready).',
  };
}

async function authedTelecallFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) {
    throw new Error('Please sign in to continue.');
  }

  const res = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 404 && !data?.error) {
      throw new Error(
        'Telecalling API endpoint is not reachable (404). Ensure the backend API is deployed or run locally with `vercel dev`.'
      );
    }
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return (data ?? {}) as T;
}

export async function fetchDoctorPhoneStatus(): Promise<DoctorPhoneStatus> {
  return authedTelecallFetch<DoctorPhoneStatus>('/api/telecalling/doctor-phone', {
    method: 'POST',
    body: JSON.stringify({ action: 'status' }),
  });
}

export async function sendDoctorPhoneOtp(mobileNumber: string): Promise<{
  sent: boolean;
  maskedPhone: string;
  carrierHint?: string;
  expiresInSeconds: number;
}> {
  return authedTelecallFetch('/api/telecalling/doctor-phone', {
    method: 'POST',
    body: JSON.stringify({ action: 'send-otp', mobileNumber }),
  });
}

export async function verifyDoctorPhoneOtp(otpCode: string): Promise<DoctorPhoneStatus> {
  return authedTelecallFetch('/api/telecalling/doctor-phone', {
    method: 'POST',
    body: JSON.stringify({ action: 'verify-otp', otpCode }),
  });
}

export async function startDoctorPhoneReverification(): Promise<DoctorPhoneStatus> {
  return authedTelecallFetch('/api/telecalling/doctor-phone', {
    method: 'POST',
    body: JSON.stringify({ action: 'reverify-start' }),
  });
}

export async function initiateMaskedCall(
  appointmentId: string,
  maxDurationSeconds = 1800,
  isReconnect = false
): Promise<TelecallSession> {
  const res = await authedTelecallFetch<{ call: TelecallSession }>('/api/telecalling/calls', {
    method: 'POST',
    body: JSON.stringify({
      action: isReconnect ? 'reconnect' : 'initiate',
      appointmentId,
      maxDurationSeconds,
    }),
  });
  return res.call;
}

export async function controlMaskedCall(
  appointmentId: string,
  callId: string,
  action: 'hold' | 'resume' | 'end'
): Promise<TelecallSession> {
  const res = await authedTelecallFetch<{ call: TelecallSession }>('/api/telecalling/calls', {
    method: 'POST',
    body: JSON.stringify({ action, appointmentId, callId }),
  });
  return res.call;
}

export async function savePostCallClinicalNotes(
  appointmentId: string,
  callId: string,
  notes: string
): Promise<void> {
  await authedTelecallFetch('/api/telecalling/calls', {
    method: 'POST',
    body: JSON.stringify({ action: 'save-notes', appointmentId, callId, notes }),
  });
}

export function subscribeToAppointmentCalls(
  appointmentId: string,
  onUpdate: (calls: TelecallSession[]) => void
): () => void {
  const q = query(
    collection(db, 'telephony_calls'),
    where('appointmentId', '==', appointmentId),
    orderBy('createdAt', 'desc'),
    limit(10)
  );
  return onSnapshot(
    q,
    snap => {
      onUpdate(snap.docs.map(d => d.data() as TelecallSession));
    },
    err => {
      console.warn('[Telecalling] Live call listener error:', err);
    }
  );
}

export function subscribeToCallSession(
  callId: string,
  onUpdate: (session: TelecallSession | null) => void
): () => void {
  return onSnapshot(
    doc(db, 'telephony_calls', callId),
    snap => {
      onUpdate(snap.exists() ? (snap.data() as TelecallSession) : null);
    },
    err => {
      console.warn('[Telecalling] Call session listener error:', err);
    }
  );
}
