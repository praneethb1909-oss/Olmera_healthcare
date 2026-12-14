/**
 * Olmera Healthcare - Appointment Booking & Lifecycle Service
 *
 * Provides:
 * - Canonical AppointmentStatus lifecycle ('scheduled' -> 'confirmed' -> 'in_progress' -> 'completed' | 'cancelled')
 * - Atomic Firestore transaction booking (appointment_slots/{doctorId}_{date}_{timeKey}) to prevent double-booking
 * - Past-date and past-slot enforcement
 * - Role-gated status transitions (only doctor/admin can confirm, start, or complete; patient can only cancel)
 */

import { db, isFirebaseConfigured } from '../../lib/firebase';
import {
  collection,
  doc,
  getDoc,
  runTransaction,
  updateDoc,
} from 'firebase/firestore';
import { isSlotInPast } from './slotManagement';

export type AppointmentStatus =
  | 'scheduled'
  | 'confirmed'
  | 'in_progress'
  | 'completed'
  | 'cancelled'
  | 'checked_in';

export interface AppointmentRecord {
  id: string;
  patient_id: string;
  patient_name?: string;
  patient_email?: string;
  doctor_id: string;
  doctor_user_id?: string;
  doctor_name?: string;
  hospital_name?: string;
  appointment_date: string;
  appointment_time: string;
  duration_minutes?: number;
  type?: string;
  location_name?: string;
  reason?: string;
  notes?: string;
  fee?: number;
  payment_status?: string;
  family_member_id?: string;
  family_member_name?: string;
  slot_id?: string;
  status: AppointmentStatus;
  created_at: string;
  updated_at: string;
  status_updated_by?: string;
  status_updated_role?: string;
  completed_at?: string;
  cancelled_at?: string;
}

export interface BookAppointmentInput {
  patient_id: string;
  patient_name?: string;
  patient_email?: string;
  doctor_id: string;
  doctor_user_id?: string;
  doctor_name?: string;
  hospital_name?: string;
  appointment_date: string;
  appointment_time: string;
  duration_minutes?: number;
  type?: string;
  location_name?: string;
  reason?: string;
  notes?: string;
  fee?: number;
  payment_status?: string;
  family_member_id?: string;
  family_member_name?: string;
  leadTimeMinutes?: number;
}

export interface AppointmentActionResult<T = AppointmentRecord> {
  success: boolean;
  appointment?: T;
  error?: string;
}

const LOCAL_SLOTS_KEY = 'olmera_local_appointment_slots_v1';
const LOCAL_APPOINTMENTS_KEY = 'olmera_local_appointments_v1';

const VALID_TRANSITIONS: Record<AppointmentStatus, AppointmentStatus[]> = {
  scheduled: ['confirmed', 'cancelled'],
  confirmed: ['checked_in', 'in_progress', 'cancelled'],
  checked_in: ['in_progress', 'completed', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

const DOCTOR_OR_ADMIN_ROLES = new Set([
  'doctor',
  'admin',
  'super_admin',
  'hospital_director',
  'chief_medical_officer',
  'hospital_administrator',
  'department_head',
]);

export function normalizeAppointmentStatus(status?: string): AppointmentStatus {
  const s = String(status || 'scheduled').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (s === 'pending' || s === 'scheduled') return 'scheduled';
  if (s === 'confirmed') return 'confirmed';
  if (s === 'checked_in') return 'checked_in';
  if (s === 'in_progress' || s === 'ongoing' || s === 'active') return 'in_progress';
  if (s === 'completed' || s === 'done') return 'completed';
  if (s === 'cancelled' || s === 'canceled') return 'cancelled';
  return 'scheduled';
}

export function buildSlotDocId(doctorId: string, appointmentDate: string, appointmentTime: string): string {
  const cleanDoc = String(doctorId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanDate = String(appointmentDate || '').trim();
  const timeParts = String(appointmentTime || '').trim().split(':');
  const hh = (timeParts[0] || '00').padStart(2, '0');
  const mm = (timeParts[1] || '00').padStart(2, '0');
  return `${cleanDoc}_${cleanDate}_${hh}${mm}`;
}

export function getAllowedNextStatuses(
  currentStatus: string,
  actorRole: string
): AppointmentStatus[] {
  const normalized = normalizeAppointmentStatus(currentStatus);
  const allowed = VALID_TRANSITIONS[normalized] || [];
  const role = String(actorRole || '').trim().toLowerCase();

  if (role === 'patient') {
    return allowed.filter((st) => st === 'cancelled');
  }
  if (DOCTOR_OR_ADMIN_ROLES.has(role)) {
    return allowed;
  }
  return [];
}

function readLocalMap<T>(key: string): Record<string, T> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeLocalMap<T>(key: string, data: Record<string, T>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // ignore storage quota errors
  }
}

export async function bookAppointmentAtomic(
  input: BookAppointmentInput
): Promise<AppointmentActionResult> {
  if (!input.patient_id || !input.doctor_id || !input.appointment_date || !input.appointment_time) {
    return {
      success: false,
      error: 'Patient, doctor, date, and time are required to book an appointment.',
    };
  }

  const leadTime = typeof input.leadTimeMinutes === 'number' ? input.leadTimeMinutes : 60;
  if (isSlotInPast(input.appointment_date, input.appointment_time, new Date(), leadTime)) {
    return {
      success: false,
      error: 'Selected time slot is in the past or within the minimum booking lead time. Please choose an upcoming slot.',
    };
  }

  const normalizedTime =
    input.appointment_time.trim().length === 5
      ? `${input.appointment_time.trim()}:00`
      : input.appointment_time.trim();
  const slotDocId = buildSlotDocId(input.doctor_id, input.appointment_date, normalizedTime);
  const nowISO = new Date().toISOString();

  if (isFirebaseConfigured) {
    try {
      const slotRef = doc(db, 'appointment_slots', slotDocId);
      const appointmentRef = doc(collection(db, 'appointments'));

      const record: AppointmentRecord = {
        id: appointmentRef.id,
        patient_id: input.patient_id,
        patient_name: input.patient_name || '',
        patient_email: input.patient_email || '',
        doctor_id: input.doctor_id,
        doctor_user_id: input.doctor_user_id || input.doctor_id,
        doctor_name: input.doctor_name || '',
        hospital_name: input.hospital_name || '',
        appointment_date: input.appointment_date,
        appointment_time: normalizedTime,
        duration_minutes: input.duration_minutes || 20,
        type: input.type || 'In-person',
        location_name: input.location_name || input.hospital_name || '',
        reason: input.reason || '',
        notes: input.notes || '',
        fee: typeof input.fee === 'number' ? input.fee : 0,
        payment_status: input.payment_status || 'pending',
        family_member_id: input.family_member_id || '',
        family_member_name: input.family_member_name || '',
        slot_id: slotDocId,
        status: 'scheduled',
        created_at: nowISO,
        updated_at: nowISO,
      };

      await runTransaction(db, async (tx) => {
        const slotSnap = await tx.get(slotRef);
        if (slotSnap.exists()) {
          const slotStatus = String(slotSnap.data()?.status || '').toLowerCase();
          if (slotStatus !== 'cancelled' && slotStatus !== 'rejected') {
            throw new Error('This time slot has already been booked. Please select another available slot.');
          }
        }

        tx.set(slotRef, {
          doctor_id: input.doctor_id,
          appointment_date: input.appointment_date,
          appointment_time: normalizedTime,
          appointment_id: appointmentRef.id,
          patient_id: input.patient_id,
          status: 'scheduled',
          updated_at: nowISO,
        });

        tx.set(appointmentRef, record);
      });

      return { success: true, appointment: record };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Unable to reserve slot. Please try another time.',
      };
    }
  }

  // Local fallback when Firebase is running with demo/placeholder config
  const slots = readLocalMap<{ status: string; appointment_id: string }>(LOCAL_SLOTS_KEY);
  const existingSlot = slots[slotDocId];
  if (existingSlot && !['cancelled', 'rejected'].includes(String(existingSlot.status).toLowerCase())) {
    return {
      success: false,
      error: 'This time slot has already been booked. Please select another available slot.',
    };
  }

  const localId = `apt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const localRecord: AppointmentRecord = {
    id: localId,
    patient_id: input.patient_id,
    patient_name: input.patient_name || '',
    patient_email: input.patient_email || '',
    doctor_id: input.doctor_id,
    doctor_user_id: input.doctor_user_id || input.doctor_id,
    doctor_name: input.doctor_name || '',
    hospital_name: input.hospital_name || '',
    appointment_date: input.appointment_date,
    appointment_time: normalizedTime,
    duration_minutes: input.duration_minutes || 20,
    type: input.type || 'In-person',
    location_name: input.location_name || input.hospital_name || '',
    reason: input.reason || '',
    notes: input.notes || '',
    fee: typeof input.fee === 'number' ? input.fee : 0,
    payment_status: input.payment_status || 'pending',
    family_member_id: input.family_member_id || '',
    family_member_name: input.family_member_name || '',
    slot_id: slotDocId,
    status: 'scheduled',
    created_at: nowISO,
    updated_at: nowISO,
  };

  slots[slotDocId] = { status: 'scheduled', appointment_id: localId };
  writeLocalMap(LOCAL_SLOTS_KEY, slots);

  const localAppointments = readLocalMap<AppointmentRecord>(LOCAL_APPOINTMENTS_KEY);
  localAppointments[localId] = localRecord;
  writeLocalMap(LOCAL_APPOINTMENTS_KEY, localAppointments);

  return { success: true, appointment: localRecord };
}

export async function transitionAppointmentStatus(
  appointmentId: string,
  nextStatus: AppointmentStatus,
  actorRole: string,
  actorId: string
): Promise<AppointmentActionResult> {
  if (!appointmentId || !actorId) {
    return { success: false, error: 'Appointment ID and actor ID are required.' };
  }

  const role = String(actorRole || '').trim().toLowerCase();
  const isPatient = role === 'patient';
  const isDoctorOrAdmin = DOCTOR_OR_ADMIN_ROLES.has(role);

  if (!isPatient && !isDoctorOrAdmin) {
    return { success: false, error: 'Unauthorized role for appointment status update.' };
  }

  if (isPatient && nextStatus !== 'cancelled') {
    return {
      success: false,
      error: 'Patients can only cancel their own appointments. Only doctors or admins can confirm, start, or complete consultations.',
    };
  }

  const nowISO = new Date().toISOString();

  if (isFirebaseConfigured) {
    try {
      const aptRef = doc(db, 'appointments', appointmentId);
      const snap = await getDoc(aptRef);
      if (!snap.exists()) {
        return { success: false, error: 'Appointment not found.' };
      }

      const data = snap.data() as AppointmentRecord;
      const currentStatus = normalizeAppointmentStatus(data.status);

      if (isPatient && data.patient_id !== actorId) {
        return { success: false, error: 'You can only cancel your own appointments.' };
      }

      const allowed = VALID_TRANSITIONS[currentStatus] || [];
      if (!allowed.includes(nextStatus)) {
        return {
          success: false,
          error: `Invalid status transition from "${currentStatus}" to "${nextStatus}".`,
        };
      }

      const updatePayload: Record<string, any> = {
        status: nextStatus,
        updated_at: nowISO,
        status_updated_by: actorId,
        status_updated_role: role,
      };
      if (nextStatus === 'completed') updatePayload.completed_at = nowISO;
      if (nextStatus === 'cancelled') updatePayload.cancelled_at = nowISO;

      await updateDoc(aptRef, updatePayload);

      const slotId =
        data.slot_id ||
        (data.doctor_id && data.appointment_date && data.appointment_time
          ? buildSlotDocId(data.doctor_id, data.appointment_date, data.appointment_time)
          : '');
      if (slotId) {
        updateDoc(doc(db, 'appointment_slots', slotId), {
          status: nextStatus,
          updated_at: nowISO,
        }).catch(() => {});
      }

      return {
        success: true,
        appointment: { ...data, ...updatePayload, id: appointmentId } as AppointmentRecord,
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Failed to update appointment status.',
      };
    }
  }

  // Local fallback
  const localAppointments = readLocalMap<AppointmentRecord>(LOCAL_APPOINTMENTS_KEY);
  const existing = localAppointments[appointmentId];
  if (!existing) {
    return { success: false, error: 'Appointment not found.' };
  }

  const currentStatus = normalizeAppointmentStatus(existing.status);
  if (isPatient && existing.patient_id !== actorId) {
    return { success: false, error: 'You can only cancel your own appointments.' };
  }

  const allowed = VALID_TRANSITIONS[currentStatus] || [];
  if (!allowed.includes(nextStatus)) {
    return {
      success: false,
      error: `Invalid status transition from "${currentStatus}" to "${nextStatus}".`,
    };
  }

  const updated: AppointmentRecord = {
    ...existing,
    status: nextStatus,
    updated_at: nowISO,
    status_updated_by: actorId,
    status_updated_role: role,
    ...(nextStatus === 'completed' ? { completed_at: nowISO } : {}),
    ...(nextStatus === 'cancelled' ? { cancelled_at: nowISO } : {}),
  };

  localAppointments[appointmentId] = updated;
  writeLocalMap(LOCAL_APPOINTMENTS_KEY, localAppointments);

  if (existing.slot_id) {
    const slots = readLocalMap<{ status: string; appointment_id: string }>(LOCAL_SLOTS_KEY);
    if (slots[existing.slot_id]) {
      slots[existing.slot_id].status = nextStatus;
      writeLocalMap(LOCAL_SLOTS_KEY, slots);
    }
  }

  return { success: true, appointment: updated };
}
