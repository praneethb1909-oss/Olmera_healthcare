import { db, isFirebaseConfigured } from '../../lib/firebase';
import { doc, setDoc, addDoc, collection } from 'firebase/firestore';
import { auditLogger } from '../auth/auditLogger';
import { sanitizePlainText } from '../security/securityControls';

export type EmergencySeverity = 'mild' | 'moderate' | 'severe' | 'life-threatening';
export type EmergencyRequestStatus = 'pending' | 'accepted' | 'rejected';

export interface EmergencyAuditEntry {
  id: string;
  action: 'submitted' | 'accepted' | 'rejected';
  actorId: string;
  actorName: string;
  actorRole: 'patient' | 'doctor';
  notes?: string;
  timestamp: string;
}

export interface EmergencyAppointmentRequest {
  id: string;
  patientId: string;
  patientName: string;
  patientEmail: string;
  doctorId: string;
  doctorName: string;
  doctorEmail?: string;
  hospitalName: string;
  requestedDate: string;
  requestedTime: string;
  problem: string;
  symptoms: string;
  symptomStart: string;
  severity: EmergencySeverity;
  immediateAttentionRequired: boolean;
  isLifeThreatening: boolean;
  matchedKeywords: string[];
  status: EmergencyRequestStatus; // Always starts as 'pending' — never auto-confirmed
  submittedAt: string;
  doctorRespondedAt?: string;
  doctorResponseNote?: string;
  auditTrail: EmergencyAuditEntry[];
}

export interface EmergencyNotification {
  id: string;
  recipientRole: 'doctor' | 'patient';
  recipientIdOrEmail: string;
  requestId: string;
  title: string;
  message: string;
  read: boolean;
  createdAt: string;
}

const REQUESTS_KEY = 'olmera_emergency_requests_v1';
const NOTIFICATIONS_KEY = 'olmera_emergency_notifications_v1';

const LIFE_THREATENING_KEYWORDS = [
  'chest pain',
  'difficulty breathing',
  'shortness of breath',
  'cannot breathe',
  'unconscious',
  'fainting',
  'severe bleeding',
  'stroke',
  'seizure',
  'anaphylaxis',
  'heart attack',
  'cardiac arrest',
  'choking',
  'suicidal',
];

const memoryRequests = new Map<string, EmergencyAppointmentRequest[]>();
const memoryNotifications = new Map<string, EmergencyNotification[]>();
const listeners = new Set<() => void>();

function notifyListeners() {
  listeners.forEach((cb) => {
    try { cb(); } catch { /* ignore */ }
  });
}

function readRequests(): EmergencyAppointmentRequest[] {
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(REQUESTS_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      // ignore
    }
  }
  return memoryRequests.get(REQUESTS_KEY) || [];
}

function writeRequests(list: EmergencyAppointmentRequest[]) {
  memoryRequests.set(REQUESTS_KEY, list);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(REQUESTS_KEY, JSON.stringify(list));
    } catch {
      // ignore
    }
  }
  notifyListeners();
}

function readNotifications(): EmergencyNotification[] {
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(NOTIFICATIONS_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      // ignore
    }
  }
  return memoryNotifications.get(NOTIFICATIONS_KEY) || [];
}

function writeNotifications(list: EmergencyNotification[]) {
  memoryNotifications.set(NOTIFICATIONS_KEY, list);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify(list));
    } catch {
      // ignore
    }
  }
  notifyListeners();
}

export function analyzeEmergencySeverity(params: {
  problem: string;
  symptoms: string;
  severity: EmergencySeverity;
  immediateAttentionRequired?: boolean;
}): { isLifeThreatening: boolean; matchedKeywords: string[]; warningMessage?: string } {
  const combined = `${params.problem || ''} ${params.symptoms || ''}`.toLowerCase();
  const matchedKeywords = LIFE_THREATENING_KEYWORDS.filter((kw) => combined.includes(kw));
  const isLifeThreatening = params.severity === 'life-threatening' || matchedKeywords.length > 0;
  return {
    isLifeThreatening,
    matchedKeywords,
    ...(isLifeThreatening
      ? {
          warningMessage:
            'Warning: Your responses indicate a potentially life-threatening emergency. Seek immediate in-person emergency medical care (call 108 or go to the nearest Emergency Room) rather than waiting for a telehealth response.',
        }
      : {}),
  };
}

class EmergencyAppointmentService {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  getAllRequests(): EmergencyAppointmentRequest[] {
    return readRequests();
  }

  getRequestsForDoctor(doctorId?: string, doctorEmail?: string): EmergencyAppointmentRequest[] {
    const idNorm = (doctorId || '').trim().toLowerCase();
    const emailNorm = (doctorEmail || '').trim().toLowerCase();
    return readRequests().filter((r) => {
      if (!idNorm && !emailNorm) return true;
      return (
        (idNorm && r.doctorId.trim().toLowerCase() === idNorm) ||
        (emailNorm && (r.doctorEmail || '').trim().toLowerCase() === emailNorm)
      );
    });
  }

  getRequestsForPatient(patientId: string): EmergencyAppointmentRequest[] {
    return readRequests().filter((r) => r.patientId === patientId);
  }

  getNotificationsForRecipient(recipientIdOrEmail: string): EmergencyNotification[] {
    const norm = (recipientIdOrEmail || '').trim().toLowerCase();
    return readNotifications().filter(
      (n) => n.recipientIdOrEmail.trim().toLowerCase() === norm
    );
  }

  async submitEmergencyRequest(input: {
    patientId: string;
    patientName: string;
    patientEmail: string;
    doctorId: string;
    doctorName: string;
    doctorEmail?: string;
    hospitalName: string;
    requestedDate: string;
    requestedTime: string;
    problem: string;
    symptoms: string;
    symptomStart: string;
    severity: EmergencySeverity;
    immediateAttentionRequired: boolean;
  }): Promise<{ success: boolean; request?: EmergencyAppointmentRequest; error?: string }> {
    const problem = sanitizePlainText(input.problem, 500).trim();
    const symptoms = sanitizePlainText(input.symptoms, 500).trim();
    const symptomStart = sanitizePlainText(input.symptomStart, 120).trim();

    if (problem.length < 3) {
      return { success: false, error: 'Please describe the emergency or medical problem you are experiencing.' };
    }
    if (symptoms.length < 2) {
      return { success: false, error: 'Please describe your current symptoms.' };
    }
    if (!symptomStart) {
      return { success: false, error: 'Please specify when the symptoms started.' };
    }
    if (!['mild', 'moderate', 'severe', 'life-threatening'].includes(input.severity)) {
      return { success: false, error: 'Please select a valid severity level.' };
    }
    if (!input.requestedDate || !input.requestedTime) {
      return { success: false, error: 'Please select your preferred date and time.' };
    }

    const analysis = analyzeEmergencySeverity({
      problem,
      symptoms,
      severity: input.severity,
      immediateAttentionRequired: input.immediateAttentionRequired,
    });

    const now = new Date().toISOString();
    const request: EmergencyAppointmentRequest = {
      id: `emg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      patientId: input.patientId,
      patientName: sanitizePlainText(input.patientName, 120),
      patientEmail: sanitizePlainText(input.patientEmail, 254).toLowerCase(),
      doctorId: input.doctorId,
      doctorName: sanitizePlainText(input.doctorName, 120),
      ...(input.doctorEmail ? { doctorEmail: input.doctorEmail.toLowerCase() } : {}),
      hospitalName: sanitizePlainText(input.hospitalName, 140),
      requestedDate: input.requestedDate,
      requestedTime: input.requestedTime,
      problem,
      symptoms,
      symptomStart,
      severity: input.severity,
      immediateAttentionRequired: Boolean(input.immediateAttentionRequired),
      isLifeThreatening: analysis.isLifeThreatening,
      matchedKeywords: analysis.matchedKeywords,
      status: 'pending',
      submittedAt: now,
      auditTrail: [
        {
          id: `emg-aud-${Date.now().toString(36)}`,
          action: 'submitted',
          actorId: input.patientId,
          actorName: input.patientName,
          actorRole: 'patient',
          notes: `Emergency request submitted for ${input.requestedDate} at ${input.requestedTime} (${input.severity}).`,
          timestamp: now,
        },
      ],
    };

    const current = readRequests();
    writeRequests([request, ...current]);

    const docNotif: EmergencyNotification = {
      id: `notif-${Date.now().toString(36)}-doc`,
      recipientRole: 'doctor',
      recipientIdOrEmail: input.doctorEmail || input.doctorId,
      requestId: request.id,
      title: `Urgent Emergency Request (${input.severity.toUpperCase()})`,
      message: `${request.patientName} requested an emergency consultation on ${request.requestedDate} at ${request.requestedTime}. Reason: ${request.problem}`,
      read: false,
      createdAt: now,
    };
    writeNotifications([docNotif, ...readNotifications()]);

    if (isFirebaseConfigured) {
      try {
        await setDoc(doc(db, 'emergency_appointments', request.id), request, { merge: true });
        await setDoc(doc(db, 'notifications', docNotif.id), docNotif, { merge: true });
      } catch (e) {
        console.warn('Firestore emergency request persistence warning:', e);
      }
    }

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      email: request.patientEmail,
      role: 'patient',
      details: `Emergency appointment request (${request.id}) submitted to ${request.doctorName} for ${request.requestedDate} ${request.requestedTime}. Status: pending.`,
    });

    return { success: true, request };
  }

  async respondToEmergencyRequest(
    requestId: string,
    doctorActor: { id: string; name: string; email?: string },
    decision: 'accepted' | 'rejected',
    note?: string
  ): Promise<{ success: boolean; request?: EmergencyAppointmentRequest; error?: string }> {
    const list = readRequests();
    const idx = list.findIndex((r) => r.id === requestId);
    if (idx === -1) return { success: false, error: 'Emergency request not found.' };

    const target = list[idx];
    if (target.status !== 'pending') {
      return { success: false, error: `This emergency request has already been ${target.status}.` };
    }

    const now = new Date().toISOString();
    const cleanNote = note ? sanitizePlainText(note, 300).trim() : undefined;
    const updated: EmergencyAppointmentRequest = {
      ...target,
      status: decision,
      doctorRespondedAt: now,
      ...(cleanNote ? { doctorResponseNote: cleanNote } : {}),
      auditTrail: [
        ...target.auditTrail,
        {
          id: `emg-aud-${Date.now().toString(36)}`,
          action: decision,
          actorId: doctorActor.id,
          actorName: doctorActor.name,
          actorRole: 'doctor',
          ...(cleanNote ? { notes: cleanNote } : {}),
          timestamp: now,
        },
      ],
    };

    const nextList = [...list];
    nextList[idx] = updated;
    writeRequests(nextList);

    const patientNotif: EmergencyNotification = {
      id: `notif-${Date.now().toString(36)}-pt`,
      recipientRole: 'patient',
      recipientIdOrEmail: target.patientId,
      requestId: target.id,
      title:
        decision === 'accepted'
          ? 'Emergency Appointment Accepted'
          : 'Emergency Appointment Request Declined',
      message:
        decision === 'accepted'
          ? `${doctorActor.name} accepted your emergency consultation for ${target.requestedDate} at ${target.requestedTime}.${cleanNote ? ` Note: ${cleanNote}` : ''}`
          : `${doctorActor.name} was unable to accept your emergency request for ${target.requestedDate} at ${target.requestedTime}.${cleanNote ? ` Note: ${cleanNote}` : ' Please seek immediate in-person emergency care if urgent.'}`,
      read: false,
      createdAt: now,
    };
    writeNotifications([patientNotif, ...readNotifications()]);

    if (isFirebaseConfigured) {
      try {
        await setDoc(doc(db, 'emergency_appointments', updated.id), updated, { merge: true });
        await setDoc(doc(db, 'notifications', patientNotif.id), patientNotif, { merge: true });
        if (decision === 'accepted') {
          await addDoc(collection(db, 'appointments'), {
            patient_id: target.patientId,
            doctor_id: target.doctorId,
            appointment_date: target.requestedDate,
            appointment_time: target.requestedTime.length === 5 ? `${target.requestedTime}:00` : target.requestedTime,
            status: 'confirmed',
            type: 'Tele-consultation',
            is_emergency: true,
            notes: `Emergency Consultation: ${target.problem}`,
            created_at: now,
          });
        }
      } catch (e) {
        console.warn('Firestore emergency response persistence warning:', e);
      }
    }

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      email: doctorActor.email || doctorActor.id,
      role: 'doctor',
      details: `Doctor ${doctorActor.name} ${decision} emergency request (${requestId}) for patient ${target.patientName}.`,
    });

    return { success: true, request: updated };
  }
}

export const emergencyAppointmentService = new EmergencyAppointmentService();
