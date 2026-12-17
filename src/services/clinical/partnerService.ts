/**
 * Olmera Healthcare - Partner Portals Data Service
 * Supports Diagnostic Lab requisition tracking, Firestore persistence (with localStorage fallback),
 * automatic medical_reports publishing, and doctor notifications.
 */

import { db, isFirebaseConfigured } from '../../lib/firebase';
import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { notificationService } from '../notifications/notificationService';
import { HEALTHCARE_FACILITIES } from '../location/facilitiesRegistry';

export interface DiagnosticLabOption {
  id: string;
  name: string;
  location: string;
  address: string;
  phone: string;
  isOpen24x7: boolean;
  diagnosticServices: string[];
}

export interface StructuredBiomarker {
  name: string;
  value: string;
  unit: string;
  referenceRange: string;
  status: 'normal' | 'high' | 'low';
}

export interface LabAuditEntry {
  timestamp: string;
  status: string;
  actorId?: string;
  actorRole?: string;
  actorName?: string;
  note?: string;
}

export interface DiagnosticRequisition {
  id: string;
  patientId: string;
  patientName: string;
  referringDoctorId: string;
  referringDoctorName: string;
  hospitalId?: string;
  hospitalName?: string;
  assignedLabId?: string;
  assignedLabName?: string;
  assignedLabLocation?: string;
  appointmentId?: string;
  testName: string;
  testNames?: string[];
  doctorInstructions?: string;
  urgency?: 'routine' | 'urgent' | 'stat';
  status: 'pending' | 'accepted' | 'sample_collected' | 'processing' | 'completed' | 'ordered' | 'analyzing' | 'cancelled';
  createdAt: string;
  orderedAt?: string;
  acceptedAt?: string;
  sampleCollectedAt?: string;
  completedAt?: string;
  summaryReport?: string;
  reportFileUrl?: string;
  reportFileName?: string;
  reportId?: string;
  biomarkers: StructuredBiomarker[];
  biomarkersRecorded?: any[];
  auditTrail?: LabAuditEntry[];
}

export type LabRequisition = DiagnosticRequisition;

const STORAGE_LAB_KEY = 'olmera_lab_requisitions';
const STORAGE_NOTIF_KEY = 'olmera_lab_notifications';
let memoryStore: DiagnosticRequisition[] | null = null;
const requisitionListeners = new Set<() => void>();

function notifyRequisitionListeners(): void {
  requisitionListeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // ignore listener error
    }
  });
}

export class PartnerService {
  subscribe(listener: () => void): () => void {
    requisitionListeners.add(listener);
    if (isFirebaseConfigured) {
      try {
        const q = query(collection(db, 'lab_requisitions'), orderBy('createdAt', 'desc'));
        const unsub = onSnapshot(
          q,
          (snap) => {
            const remote = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as DiagnosticRequisition));
            if (remote.length > 0) {
              this.saveRequisitions(remote, false);
              listener();
            }
          },
          () => {
            // ignore permission/offline snapshot errors; fallback remains active
          }
        );
        return () => {
          requisitionListeners.delete(listener);
          unsub();
        };
      } catch {
        // fallback to local listener only
      }
    }
    return () => {
      requisitionListeners.delete(listener);
    };
  }

  getRequisitions(): DiagnosticRequisition[] {
    try {
      if (typeof localStorage !== 'undefined') {
        const data = localStorage.getItem(STORAGE_LAB_KEY);
        if (data) return JSON.parse(data);
      } else if (memoryStore) {
        return memoryStore;
      }
    } catch (e) {
      console.warn('Lab requisition parsing error', e);
    }

    const defaultList: DiagnosticRequisition[] = [
      {
        id: 'req-001',
        patientId: 'demo-patient-uid',
        patientName: 'Priya Sharma',
        referringDoctorId: 'doc-1',
        referringDoctorName: 'Dr. A Suresh',
        hospitalId: 'hosp-01',
        hospitalName: 'Olmera Center for Health',
        testName: 'Complete Blood Picture (CBP) & Fasting Glucose',
        testNames: ['Complete Blood Picture (CBP)', 'Fasting Blood Glucose'],
        doctorInstructions: 'Collect fasting sample after 8-10 hours overnight fast.',
        urgency: 'routine',
        status: 'sample_collected',
        createdAt: new Date(Date.now() - 4 * 3600000).toISOString(),
        orderedAt: new Date(Date.now() - 4 * 3600000).toISOString(),
        sampleCollectedAt: new Date(Date.now() - 2 * 3600000).toISOString(),
        biomarkers: [
          { name: 'Fasting Blood Sugar', value: '118', unit: 'mg/dL', referenceRange: '70 - 100', status: 'high' },
          { name: 'Hemoglobin', value: '13.2', unit: 'g/dL', referenceRange: '12.0 - 15.5', status: 'normal' }
        ]
      },
      {
        id: 'req-002',
        patientId: 'p-002',
        patientName: 'K. Venkat Rao',
        referringDoctorId: 'doc-2',
        referringDoctorName: 'Dr. Anita Tripathy',
        hospitalId: 'hosp-01',
        hospitalName: 'Olmera Institute of Medical Sciences',
        testName: 'Serum Creatinine & Electrolytes Panel',
        testNames: ['Serum Creatinine', 'Electrolytes Panel (Na, K, Cl)'],
        doctorInstructions: 'Urgent renal function check prior to follow-up.',
        urgency: 'urgent',
        status: 'processing',
        createdAt: new Date(Date.now() - 6 * 3600000).toISOString(),
        orderedAt: new Date(Date.now() - 6 * 3600000).toISOString(),
        sampleCollectedAt: new Date(Date.now() - 3 * 3600000).toISOString(),
        biomarkers: [
          { name: 'Serum Creatinine', value: '1.4', unit: 'mg/dL', referenceRange: '0.7 - 1.2', status: 'high' }
        ]
      }
    ];

    if (typeof localStorage === 'undefined') {
      memoryStore = defaultList;
    }
    return defaultList;
  }

  async fetchRequisitionsFromFirestore(): Promise<DiagnosticRequisition[]> {
    if (!isFirebaseConfigured) return this.getRequisitions();
    try {
      const q = query(collection(db, 'lab_requisitions'), orderBy('createdAt', 'desc'));
      const snap = await getDocs(q);
      const remote = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as DiagnosticRequisition));
      if (remote.length > 0) {
        this.saveRequisitions(remote, false);
        return remote;
      }
    } catch (e) {
      console.warn('Firestore lab_requisitions read fallback:', e);
    }
    return this.getRequisitions();
  }

  getLabRequisitions(): LabRequisition[] {
    return this.getRequisitions();
  }

  getRequisitionById(id: string): DiagnosticRequisition | null {
    return this.getRequisitions().find(r => r.id === id) || null;
  }

  saveRequisitions(list: DiagnosticRequisition[], notify = true): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_LAB_KEY, JSON.stringify(list));
      } else {
        memoryStore = list;
      }
      if (notify) notifyRequisitionListeners();
    } catch (e) {
      console.error('Failed to save requisitions', e);
    }
  }

  saveLabRequisitions(list: LabRequisition[]): void {
    this.saveRequisitions(list);
  }

  createRequisition(params: {
    patientId: string;
    patientName: string;
    referringDoctorId: string;
    referringDoctorName: string;
    hospitalId?: string;
    hospitalName?: string;
    assignedLabId?: string;
    assignedLabName?: string;
    assignedLabLocation?: string;
    appointmentId?: string;
    testName?: string;
    testNames?: string[];
    doctorInstructions?: string;
    urgency?: 'routine' | 'urgent' | 'stat';
  }): DiagnosticRequisition {
    const rawNames = [
      ...(Array.isArray(params.testNames) ? params.testNames : []),
      ...(params.testName ? [params.testName] : []),
    ]
      .map((s) => String(s || '').trim())
      .filter(Boolean);

    // Deduplicate test entries case-insensitively
    const seen = new Set<string>();
    const uniqueTests: string[] = [];
    for (const t of rawNames) {
      const key = t.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        uniqueTests.push(t);
      }
    }
    const resolvedTestNames = uniqueTests.length > 0 ? uniqueTests : ['Diagnostic Panel'];
    const resolvedTestName = resolvedTestNames.join(', ');

    const list = this.getRequisitions();
    const now = new Date().toISOString();
    const newReq: DiagnosticRequisition = {
      id: `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      patientId: params.patientId,
      patientName: params.patientName,
      referringDoctorId: params.referringDoctorId,
      referringDoctorName: params.referringDoctorName,
      hospitalId: params.hospitalId || 'hosp-01',
      hospitalName: params.hospitalName || 'Olmera Healthcare',
      ...(params.assignedLabId ? { assignedLabId: params.assignedLabId } : {}),
      ...(params.assignedLabName ? { assignedLabName: params.assignedLabName } : {}),
      ...(params.assignedLabLocation ? { assignedLabLocation: params.assignedLabLocation } : {}),
      ...(params.appointmentId ? { appointmentId: params.appointmentId } : {}),
      testName: resolvedTestName,
      testNames: resolvedTestNames,
      ...(params.doctorInstructions ? { doctorInstructions: params.doctorInstructions } : {}),
      urgency: params.urgency || 'routine',
      status: 'pending',
      createdAt: now,
      orderedAt: now,
      biomarkers: [],
      auditTrail: [
        {
          timestamp: now,
          status: 'pending',
          actorId: params.referringDoctorId,
          actorRole: 'doctor',
          actorName: params.referringDoctorName,
          note: params.assignedLabName
            ? `Laboratory test requisition (${resolvedTestNames.length} test${resolvedTestNames.length > 1 ? 's' : ''}) assigned to ${params.assignedLabName}.`
            : 'Laboratory test requisition submitted by ordering physician.',
        },
      ],
    };

    list.unshift(newReq);
    this.saveRequisitions(list);

    notificationService.publish({
      event: 'lab_request_submitted',
      type: 'report',
      title: 'New Laboratory Test Request',
      description: `Requisition ${newReq.id} (${newReq.urgency || 'routine'}) submitted and awaiting laboratory review.`,
      recipientRole: 'lab_technician',
      referenceId: newReq.id,
      referenceType: 'lab_requisition',
      channels: { inDashboard: true, push: true },
    });

    if (isFirebaseConfigured) {
      setDoc(doc(db, 'lab_requisitions', newReq.id), newReq, { merge: true }).catch((e) =>
        console.warn('Firestore lab_requisitions create warning:', e)
      );
    }

    return newReq;
  }

  updateRequisitionStatus(
    id: string,
    status: DiagnosticRequisition['status'],
    actorMeta?: { actorId?: string; actorRole?: string; actorName?: string; note?: string }
  ): DiagnosticRequisition | null {
    const list = this.getRequisitions();
    const item = list.find(r => r.id === id);
    if (!item) return null;

    const now = new Date().toISOString();
    item.status = status;
    if (status === 'accepted') {
      item.acceptedAt = now;
    }
    if (status === 'sample_collected') {
      item.sampleCollectedAt = now;
    }
    if (status === 'completed') {
      item.completedAt = now;
    }
    const auditEntry: LabAuditEntry = {
      timestamp: now,
      status,
      actorId: actorMeta?.actorId,
      actorRole: actorMeta?.actorRole || 'lab_technician',
      actorName: actorMeta?.actorName || 'Laboratory Staff',
      note: actorMeta?.note || `Requisition status updated to ${status.replace(/_/g, ' ')}.`,
    };
    item.auditTrail = [...(item.auditTrail || []), auditEntry];
    this.saveRequisitions(list);

    if (status === 'accepted') {
      notificationService.publish({
        event: 'lab_request_accepted',
        type: 'report',
        title: 'Lab Test Request Accepted',
        description: `Laboratory staff accepted requisition ${item.id} for processing.`,
        recipientId: item.referringDoctorId,
        recipientRole: 'doctor',
        referenceId: item.id,
        referenceType: 'lab_requisition',
      });
      if (item.patientId) {
        notificationService.publish({
          event: 'lab_request_accepted',
          type: 'report',
          title: 'Lab Sample & Test Accepted',
          description: `Your diagnostic test request (${item.id}) has been accepted by the laboratory.`,
          recipientId: item.patientId,
          recipientRole: 'patient',
          referenceId: item.id,
          referenceType: 'lab_requisition',
        });
      }
    }

    if (isFirebaseConfigured) {
      updateDoc(doc(db, 'lab_requisitions', item.id), {
        status: item.status,
        auditTrail: item.auditTrail,
        ...(item.acceptedAt ? { acceptedAt: item.acceptedAt } : {}),
        ...(item.sampleCollectedAt ? { sampleCollectedAt: item.sampleCollectedAt } : {}),
        ...(item.completedAt ? { completedAt: item.completedAt } : {}),
      }).catch((e) => console.warn('Firestore lab_requisitions status update warning:', e));
    }

    return item;
  }

  uploadDiagnosticReport(
    requisitionId: string,
    biomarkers: StructuredBiomarker[],
    summaryReport: string,
    reportFile?: { fileUrl: string; fileName: string; fileId?: string }
  ): DiagnosticRequisition {
    const list = this.getRequisitions();
    const item = list.find(r => r.id === requisitionId);

    if (!item) {
      throw new Error(`Lab requisition "${requisitionId}" not found.`);
    }

    const now = new Date().toISOString();
    const reportId = reportFile?.fileId || `lab-rep-${Date.now().toString(36)}`;

    item.biomarkers = biomarkers;
    item.summaryReport = summaryReport;
    item.status = 'completed';
    item.completedAt = now;
    item.reportId = reportId;
    if (reportFile?.fileUrl) item.reportFileUrl = reportFile.fileUrl;
    if (reportFile?.fileName) item.reportFileName = reportFile.fileName;
    item.auditTrail = [
      ...(item.auditTrail || []),
      {
        timestamp: now,
        status: 'completed',
        actorRole: 'lab_technician',
        actorName: 'Laboratory Staff',
        note: `Diagnostic report (${reportId}) uploaded and published.`,
      },
    ];

    this.saveRequisitions(list);

    notificationService.publish({
      event: 'lab_report_uploaded',
      type: 'report',
      title: 'Diagnostic Lab Report Uploaded',
      description: `Completed lab report for requisition ${item.id} is now available in your portal.`,
      recipientId: item.referringDoctorId,
      recipientRole: 'doctor',
      referenceId: item.id,
      referenceType: 'lab_requisition',
      channels: { inDashboard: true, email: true, push: true },
    });

    if (item.patientId) {
      notificationService.publish({
        event: 'lab_report_uploaded',
        type: 'report',
        title: 'Your Lab Report Is Ready',
        description: `Your diagnostic report (${item.id}) has been uploaded and is ready to view and download.`,
        recipientId: item.patientId,
        recipientRole: 'patient',
        referenceId: item.id,
        referenceType: 'lab_requisition',
        channels: { inDashboard: true, email: true, sms: true, push: true },
      });
    }

    const medicalReportRecord = {
      id: reportId,
      file_id: reportId,
      patient_id: item.patientId,
      patient_name: item.patientName,
      doctor_id: item.referringDoctorId,
      doctor_name: item.referringDoctorName,
      requisition_id: item.id,
      title: `${item.testName} — Lab Report`,
      report_type: 'Laboratory Diagnostic',
      file_name: reportFile?.fileName || `${item.id}-report.pdf`,
      file_url: reportFile?.fileUrl || '',
      summary: summaryReport,
      biomarkers,
      uploaded_by_role: 'lab_technician',
      uploaded_at: now,
    };

    const doctorNotification = {
      id: `notif-lab-${Date.now().toString(36)}`,
      recipient_id: item.referringDoctorId,
      recipient_role: 'doctor',
      patient_id: item.patientId,
      requisition_id: item.id,
      report_id: reportId,
      title: 'Diagnostic Lab Report Ready',
      message: `Lab results for ${item.patientName} (${item.testName}) have been uploaded and added to the patient's medical reports.`,
      read: false,
      created_at: now,
    };

    // Persist local fallback copies for reports & notifications
    if (typeof localStorage !== 'undefined') {
      try {
        const cachedReports = JSON.parse(localStorage.getItem('olmera_reports_cache') || '[]');
        localStorage.setItem(
          'olmera_reports_cache',
          JSON.stringify([medicalReportRecord, ...cachedReports.filter((r: any) => r.id !== reportId)].slice(0, 50))
        );
        const cachedNotifs = JSON.parse(localStorage.getItem(STORAGE_NOTIF_KEY) || '[]');
        localStorage.setItem(STORAGE_NOTIF_KEY, JSON.stringify([doctorNotification, ...cachedNotifs].slice(0, 50)));
      } catch {
        // ignore storage errors
      }
    }

    if (isFirebaseConfigured) {
      setDoc(doc(db, 'lab_requisitions', item.id), item, { merge: true }).catch((e) =>
        console.warn('Firestore lab_requisitions report update warning:', e)
      );
      setDoc(doc(db, 'medical_reports', reportId), medicalReportRecord, { merge: true }).catch((e) =>
        console.warn('Firestore medical_reports publish warning:', e)
      );
      setDoc(doc(db, 'notifications', doctorNotification.id), doctorNotification, { merge: true }).catch((e) =>
        console.warn('Firestore doctor notification warning:', e)
      );
    }

    return item;
  }

  recordLabResults(id: string, biomarkers: any[]): DiagnosticRequisition | null {
    const normalized: StructuredBiomarker[] = biomarkers.map(b => ({
      name: b.name || 'Biomarker',
      value: String(b.value || ''),
      unit: b.unit || '',
      referenceRange: b.referenceRange || '',
      status: b.isAbnormal ? 'high' : 'normal'
    }));
    return this.uploadDiagnosticReport(id, normalized, 'Laboratory test analysis concluded.');
  }

  getRequisitionsForPatient(patientId: string): DiagnosticRequisition[] {
    if (!patientId) return [];
    return this.getRequisitions().filter(r => r.patientId === patientId);
  }

  searchDiagnosticLabs(queryText = ''): DiagnosticLabOption[] {
    const q = queryText.trim().toLowerCase();
    const labs = HEALTHCARE_FACILITIES.filter(f => f.type === 'diagnostic_lab').map(f => ({
      id: f.id,
      name: f.name,
      location: `${f.city}, ${f.district}`,
      address: f.address,
      phone: f.phone,
      isOpen24x7: f.isOpen24x7,
      diagnosticServices: f.diagnosticServices || [],
    }));
    if (!q) return labs;
    return labs.filter(lab =>
      lab.name.toLowerCase().includes(q) ||
      lab.id.toLowerCase().includes(q) ||
      lab.location.toLowerCase().includes(q) ||
      lab.address.toLowerCase().includes(q)
    );
  }

  assignRequisitionToLab(
    requisitionId: string,
    lab: { id: string; name: string; location: string },
    actorName = 'Ordering Physician'
  ): DiagnosticRequisition | null {
    const list = this.getRequisitions();
    const item = list.find(r => r.id === requisitionId);
    if (!item) return null;

    const now = new Date().toISOString();
    item.assignedLabId = lab.id;
    item.assignedLabName = lab.name;
    item.assignedLabLocation = lab.location;
    item.auditTrail = [
      ...(item.auditTrail || []),
      {
        timestamp: now,
        status: item.status,
        actorRole: 'doctor',
        actorName,
        note: `Assigned requisition to ${lab.name} (${lab.location}).`,
      },
    ];
    this.saveRequisitions(list);

    if (isFirebaseConfigured) {
      updateDoc(doc(db, 'lab_requisitions', item.id), {
        assignedLabId: lab.id,
        assignedLabName: lab.name,
        assignedLabLocation: lab.location,
        auditTrail: item.auditTrail,
      }).catch(e => console.warn('Firestore lab assignment update warning:', e));
    }

    return item;
  }
}

export const partnerService = new PartnerService();
