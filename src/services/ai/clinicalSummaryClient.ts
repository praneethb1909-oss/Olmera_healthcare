/**
 * Olmera Healthcare - Client Service for Doctor AI Clinical Summary
 *
 * Calls POST /api/ai/summarize (never calls any AI provider directly and never
 * touches API keys). Approved summaries are saved to `clinical_summaries`
 * with `visible_to_patient: false` and never auto-sent to patients.
 */

import { auth, db, isFirebaseConfigured } from '../../lib/firebase';
import { collection, doc, getDoc, getDocs, query, where, addDoc, limit } from 'firebase/firestore';
import { getOrCreateCsrfToken } from '../security/securityControls';
import { auditLogger } from '../auth/auditLogger';
import type { ClinicalRecordsPayload } from '../../../api/ai/summarize';

export interface SummarizeRecordsResponse {
  success: boolean;
  summary?: string;
  thinInput?: boolean;
  tokensUsed?: number;
  error?: string;
}

/**
 * Gathers available patient records from Firestore for summarization.
 * Missing collections or fields are safely omitted.
 */
export async function gatherPatientRecordsForSummary(patient: {
  id: string;
  age?: number;
  gender?: string;
}): Promise<ClinicalRecordsPayload> {
  const payload: ClinicalRecordsPayload = {
    patientId: patient.id,
    intake: {
      age: patient.age,
      sex: patient.gender,
    },
    pastVisits: [],
    prescriptions: [],
    allergies: [],
    uploadedReportText: [],
    vitals: [],
  };

  if (!isFirebaseConfigured) return payload;

  try {
    const pSnap = await getDoc(doc(db, 'patients', patient.id));
    if (pSnap.exists()) {
      const pData = pSnap.data();
      payload.intake = {
        age: pData.age ?? patient.age,
        sex: pData.gender ?? patient.gender,
        chiefComplaint: pData.chief_complaint || pData.reason || undefined,
        symptoms: pData.symptoms || undefined,
        duration: pData.symptom_duration || undefined,
        date: pData.updated_at ? new Date(pData.updated_at).toLocaleDateString() : undefined,
      };
      if (Array.isArray(pData.allergies)) {
        payload.allergies = pData.allergies.filter((a: unknown) => typeof a === 'string' && a.trim());
      }
    }
  } catch {
    // Missing intake/patient fields handled by server
  }

  try {
    const apptSnap = await getDocs(
      query(collection(db, 'appointments'), where('patient_id', '==', patient.id), limit(10))
    );
    payload.pastVisits = apptSnap.docs
      .map(d => {
        const data = d.data();
        return {
          date: data.appointment_date || 'undated',
          notes: data.notes || data.reason || data.status || 'Consultation recorded',
          provider: data.doctor_name || undefined,
        };
      })
      .filter(v => Boolean(v.notes));
  } catch {
    // ignore missing visits
  }

  try {
    const rxSnap = await getDocs(
      query(collection(db, 'prescriptions'), where('patient_id', '==', patient.id), limit(10))
    );
    payload.prescriptions = rxSnap.docs.map(d => {
      const data = d.data();
      return {
        date: data.created_at ? new Date(data.created_at).toLocaleDateString() : undefined,
        name: data.medications || data.medication_name || 'Medication',
        dose: data.dosage || undefined,
        since: data.start_date || undefined,
      };
    });
  } catch {
    // ignore missing prescriptions
  }

  try {
    const repSnap = await getDocs(
      query(collection(db, 'medical_reports'), where('patient_id', '==', patient.id), limit(5))
    );
    payload.uploadedReportText = repSnap.docs
      .map(d => {
        const data = d.data();
        return {
          date: data.created_at ? new Date(data.created_at).toLocaleDateString() : undefined,
          title: data.title || data.report_type || 'Lab report',
          text: data.extracted_text || data.notes || '',
        };
      })
      .filter(r => Boolean(r.text));
  } catch {
    // ignore missing reports
  }

  try {
    const vitalsSnap = await getDocs(
      query(collection(db, 'vitals'), where('patient_id', '==', patient.id), limit(5))
    );
    payload.vitals = vitalsSnap.docs.map(d => {
      const data = d.data();
      return {
        date: data.recorded_at ? new Date(data.recorded_at).toLocaleDateString() : undefined,
        bp: data.blood_pressure || undefined,
        pulse: data.pulse ?? undefined,
        temp: data.temperature || undefined,
        spo2: data.spo2 || undefined,
        glucose: data.blood_glucose || undefined,
      };
    });
  } catch {
    // ignore missing vitals
  }

  return payload;
}

/**
 * Requests an AI-assisted clinical summary from POST /api/ai/summarize.
 */
export async function requestClinicalSummary(
  records: ClinicalRecordsPayload
): Promise<SummarizeRecordsResponse> {
  try {
    const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : '';
    const csrfToken = getOrCreateCsrfToken();

    const res = await fetch('/api/ai/summarize', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
      body: JSON.stringify({ records }),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        success: false,
        error: data?.error || 'Unable to generate clinical summary.',
      };
    }

    return {
      success: true,
      summary: data?.summary || '',
      thinInput: Boolean(data?.thinInput),
      tokensUsed: Number(data?.tokensUsed || 0),
    };
  } catch {
    return {
      success: false,
      error: 'Network error contacting clinical summarization service.',
    };
  }
}

/**
 * Approves and saves a doctor-reviewed summary to `clinical_summaries` (doctor-only).
 * Never visible to the patient and never auto-sent anywhere.
 */
export async function approveAndSaveClinicalSummary(params: {
  patientId: string;
  doctorId: string;
  doctorEmail: string;
  hospitalId: string;
  summaryText: string;
}): Promise<{ success: boolean; error?: string }> {
  try {
    if (isFirebaseConfigured) {
      await addDoc(collection(db, 'clinical_summaries'), {
        patient_id: params.patientId,
        doctor_id: params.doctorId,
        hospital_id: params.hospitalId,
        summary_text: params.summaryText,
        visible_to_patient: false,
        approved_by_doctor: true,
        approved_at: new Date().toISOString(),
      });
    }

    await auditLogger.logEvent({
      eventType: 'ELEVATED_ACTION',
      status: 'success',
      hospitalId: params.hospitalId,
      staffId: params.doctorId,
      email: params.doctorEmail,
      role: 'doctor',
      details: `Doctor approved and saved clinical summary for patient ref #${params.patientId.slice(-6)}.`,
    });

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to save approved summary.' };
  }
}

/**
 * Logs discard/rejection of an AI clinical summary in the audit log.
 */
export async function discardClinicalSummary(params: {
  patientId: string;
  doctorId: string;
  doctorEmail: string;
  hospitalId: string;
}): Promise<void> {
  await auditLogger.logEvent({
    eventType: 'ELEVATED_ACTION',
    status: 'blocked',
    hospitalId: params.hospitalId,
    staffId: params.doctorId,
    email: params.doctorEmail,
    role: 'doctor',
    details: `Doctor discarded AI clinical summary for patient ref #${params.patientId.slice(-6)}.`,
  });
}
