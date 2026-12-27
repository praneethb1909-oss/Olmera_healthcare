import { useEffect, useState, useCallback } from 'react';
import { db } from '../lib/firebase';
import { collection, query, where, getDocs, doc, addDoc, getDoc, updateDoc } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import {
  Pill, Plus, Search, Edit2, History, Save, X, Trash2, AlertCircle, TestTube2, CheckCircle2
} from 'lucide-react';
import { partnerService } from '../services/clinical/partnerService';
import { masterAdminService } from '../services/admin/masterAdminService';
import { OrderLabTestModal } from './clinical/OrderLabTestModal';
import { pharmacyOrderService, FulfillmentType } from '../services/clinical/pharmacyOrderService';
import { processClinicalFileUpload } from '../services/storage/clinicalStorage';
import { MedicalBackground } from './MedicalBackground';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import {
  ConsultationAttachment,
  DURATION_PRESET_OPTIONS,
  FOOD_INTERACTION_OPTIONS,
  FoodInteractionType,
  FREQUENCY_PRESET_OPTIONS,
  PrescriptionMedicineItem,
  createEmptyMedicineItem,
  normalizePrescriptionItems,
  summarizePrescriptionItems,
  validatePrescriptionItems,
} from '../services/clinical/prescriptionProtocol';
import { publishApprovedPrescription } from '../services/clinical/medicationRewardsService';
import type { ParsedMedication } from '../services/ai/prescriptionParser';

interface PrescriptionHistory {
  updated_at: string;
  reason: string;
  previous_data: any;
}

interface Prescription {
  id: string;
  patient_id: string;
  doctor_id: string;
  doctor_name: string;
  items?: PrescriptionMedicineItem[];
  medications: string;
  dosage: string;
  duration: string;
  instructions: string;
  symptoms?: string;
  diagnosis?: string;
  precautions?: string;
  medical_advice?: string;
  required_lab_tests?: string;
  fulfillment_preference?: FulfillmentType;
  supporting_documents?: ConsultationAttachment[];
  created_at: string;
  updated_at?: string;
  edit_history?: PrescriptionHistory[];
  patient_name?: string;
  status: 'active' | 'expired' | 'cancelled';
  doctor_approved?: boolean;
}

export function PrescriptionsPage() {
  const { user } = useAuth();
  const [prescriptions, setPrescriptions] = useState<Prescription[]>([]);
  const [patients, setPatients] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showHistoryId, setShowHistoryId] = useState<string | null>(null);
  const [doctorId, setDoctorId] = useState<string | null>(null);
  const [doctorName, setDoctorName] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const [selectedPatientId, setSelectedPatientId] = useState('');
  const [editReason, setEditReason] = useState('');
  const [symptoms, setSymptoms] = useState('');
  const [diagnosis, setDiagnosis] = useState('');
  const [precautions, setPrecautions] = useState('');
  const [medicalAdvice, setMedicalAdvice] = useState('');
  const [requiredLabTests, setRequiredLabTests] = useState('');
  const [fulfillmentPreference, setFulfillmentPreference] = useState<FulfillmentType>('pharmacy_pickup');
  const [supportingDocs, setSupportingDocs] = useState<ConsultationAttachment[]>([]);
  const [docUploadType, setDocUploadType] = useState<ConsultationAttachment['docType']>('handwritten_prescription');
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [medicineItems, setMedicineItems] = useState<PrescriptionMedicineItem[]>([
    createEmptyMedicineItem(1),
  ]);
  const [customFreqIds, setCustomFreqIds] = useState<Record<string, boolean>>({});
  const [customDurIds, setCustomDurIds] = useState<Record<string, boolean>>({});
  const [showLabModal, setShowLabModal] = useState(false);
  const [labNotice, setLabNotice] = useState<string | null>(null);
  const [doctorApproved, setDoctorApproved] = useState(false);

  const loadData = useCallback(async () => {
    if (!user) return;
    try {
      setLoading(true);
      let drId = user.uid;
      let drName = user.displayName || 'Doctor';

      const drSnap = await getDocs(query(collection(db, 'doctors'), where('user_id', '==', user.uid)));
      if (!drSnap.empty) {
        drId = drSnap.docs[0].id;
        drName = drSnap.docs[0].data().name || drName;
      } else if (user.email) {
        const emailSnap = await getDocs(query(collection(db, 'doctors'), where('email', '==', user.email)));
        if (!emailSnap.empty) {
          drId = emailSnap.docs[0].id;
          drName = emailSnap.docs[0].data().name || drName;
        } else {
          const directDoc = await getDoc(doc(db, 'doctors', user.uid));
          if (directDoc.exists()) {
            drId = directDoc.id;
            drName = directDoc.data().name || drName;
          }
        }
      }
      setDoctorId(drId);
      setDoctorName(drName);

      const patientMap = new Map<string, any>();

      // 1. Load patients from Firestore patients collection
      try {
        const allPatientsSnap = await getDocs(collection(db, 'patients'));
        allPatientsSnap.docs.forEach((pDoc) => {
          const data = pDoc.data();
          if (data?.full_name) {
            patientMap.set(pDoc.id, { id: pDoc.id, ...data });
          }
        });
      } catch (patientErr) {
        console.warn('Could not list all patients collection:', patientErr);
      }

      // 2. Merge patients referenced in this doctor's appointments
      const aptsSnap = await getDocs(query(collection(db, 'appointments'), where('doctor_id', '==', drId)));
      for (const aptDoc of aptsSnap.docs) {
        const aptData = aptDoc.data();
        const pid = aptData.patient_id;
        if (!pid || patientMap.has(pid)) continue;
        try {
          const pDoc = await getDoc(doc(db, 'patients', pid));
          if (pDoc.exists()) {
            patientMap.set(pDoc.id, { id: pDoc.id, ...pDoc.data() });
            continue;
          }
        } catch {
          // Fall back to appointment metadata
        }
        const fallbackName = aptData.patient_name || aptData.patient?.full_name;
        if (fallbackName) {
          patientMap.set(pid, {
            id: pid,
            full_name: fallbackName,
            phone: aptData.patient_phone || aptData.patient?.phone || '',
            email: aptData.patient_email || '',
          });
        }
      }

      // 3. Merge registered patients from masterAdminService fallback
      masterAdminService.getPatients().forEach((mp) => {
        if (mp.id && mp.fullName && !patientMap.has(mp.id)) {
          patientMap.set(mp.id, {
            id: mp.id,
            full_name: mp.fullName,
            phone: mp.phone || '',
            email: mp.email || '',
          });
        }
      });

      const pList = Array.from(patientMap.values()).sort((a, b) =>
        String(a.full_name || '').localeCompare(String(b.full_name || ''), undefined, { sensitivity: 'base' })
      );
      setPatients(pList);

      const presSnap = await getDocs(
        query(collection(db, 'prescriptions'), where('doctor_id', '==', drId))
      );

      const presList: Prescription[] = [];
      for (const d of presSnap.docs) {
        const data = d.data();
        const pInfo = pList.find(p => p.id === data.patient_id);
        presList.push({
          id: d.id,
          ...data,
          patient_name: pInfo?.full_name || 'Patient',
        } as Prescription);
      }
      presList.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
      setPrescriptions(presList);
    } catch (err) {
      console.error('Error loading prescriptions:', err);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const resetForm = () => {
    setIsAdding(false);
    setEditingId(null);
    setDoctorApproved(false);
    setSelectedPatientId('');
    setEditReason('');
    setSymptoms('');
    setDiagnosis('');
    setPrecautions('');
    setMedicalAdvice('');
    setRequiredLabTests('');
    setFulfillmentPreference('pharmacy_pickup');
    setSupportingDocs([]);
    setMedicineItems([createEmptyMedicineItem(1)]);
    setCustomFreqIds({});
    setCustomDurIds({});
    setFormError(null);
  };

  const handleAddMedicineRow = () => {
    setMedicineItems(prev => [...prev, createEmptyMedicineItem(prev.length + 1)]);
    setFormError(null);
  };

  const handleRemoveMedicineRow = (id: string) => {
    setMedicineItems(prev => (prev.length > 1 ? prev.filter(m => m.id !== id) : prev));
  };

  const handleUpdateMedicineRow = (id: string, patch: Partial<PrescriptionMedicineItem>) => {
    setMedicineItems(prev => prev.map(m => (m.id === id ? { ...m, ...patch } : m)));
    setFormError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!doctorId) return;

    const validation = validatePrescriptionItems(selectedPatientId, medicineItems);
    if (!validation.valid) {
      setFormError(validation.error || 'Please complete all required medicine fields.');
      return;
    }

    if (editingId && !editReason.trim()) {
      setFormError('Please provide a reason for modifying this prescription protocol.');
      return;
    }

    if (!doctorApproved) {
      setFormError('Doctor approval is mandatory. Check the clinical approval box before publishing this prescription.');
      return;
    }

    try {
      const timestamp = new Date().toISOString();
      const summary = summarizePrescriptionItems(medicineItems);

      const toParsedMedications = (rxId: string): ParsedMedication[] =>
        medicineItems.map((item, idx) => {
          const freq = String(item.frequency || 'Once daily');
          const lower = freq.toLowerCase();
          const slots: ('morning' | 'afternoon' | 'evening' | 'night')[] = [];
          const times: string[] = [];
          if (lower.includes('thrice') || lower.includes('1-1-1') || lower.includes('tds')) {
            slots.push('morning', 'afternoon', 'night');
            times.push('08:00', '13:00', '20:30');
          } else if (lower.includes('twice') || lower.includes('1-0-1') || lower.includes('bd')) {
            slots.push('morning', 'night');
            times.push('08:00', '20:30');
          } else if (lower.includes('night') || lower.includes('bedtime') || lower.includes('0-0-1')) {
            slots.push('night');
            times.push('20:30');
          } else {
            slots.push('morning');
            times.push('08:00');
          }
          const durMatch = String(item.duration || '7 days').match(/\d+/);
          return {
            id: `${rxId}-${item.id || idx}`,
            name: item.medicineName || 'Prescribed Medication',
            dosage: item.dosage || 'As directed',
            form: 'tablet',
            frequency: freq,
            timing: String(item.foodInteraction || item.instructions || '').toLowerCase().includes('before')
              ? 'before_food'
              : 'after_food',
            scheduleSlots: slots,
            defaultTimes: times,
            durationDays: durMatch ? Number(durMatch[0]) : 7,
            instructions: item.instructions || 'Take as prescribed by your physician.',
            prescribingDoctor: doctorName,
            prescribedDate: timestamp.slice(0, 10),
          };
        });

      if (editingId) {
        const oldPres = prescriptions.find(p => p.id === editingId);
        if (!oldPres) return;

        const newHistoryItem: PrescriptionHistory = {
          updated_at: timestamp,
          reason: editReason.trim(),
          previous_data: {
            items: oldPres.items || null,
            medications: oldPres.medications,
            dosage: oldPres.dosage,
            duration: oldPres.duration,
            instructions: oldPres.instructions,
          },
        };

        const updatedHistory = [...(oldPres.edit_history || []), newHistoryItem];

        await updateDoc(doc(db, 'prescriptions', editingId), {
          items: medicineItems,
          medications: summary.medications,
          dosage: summary.dosage,
          duration: summary.duration,
          instructions: summary.instructions,
          ...(symptoms.trim() ? { symptoms: symptoms.trim() } : {}),
          ...(diagnosis.trim() ? { diagnosis: diagnosis.trim() } : {}),
          ...(precautions.trim() ? { precautions: precautions.trim() } : {}),
          ...(medicalAdvice.trim() ? { medical_advice: medicalAdvice.trim() } : {}),
          ...(requiredLabTests.trim() ? { required_lab_tests: requiredLabTests.trim() } : {}),
          fulfillment_preference: fulfillmentPreference,
          supporting_documents: supportingDocs,
          doctor_approved: true,
          approved_by: doctorName,
          approved_at: timestamp,
          updated_at: timestamp,
          edit_history: updatedHistory,
        });
        publishApprovedPrescription({
          id: editingId,
          patientId: selectedPatientId,
          doctorId,
          doctorName,
          approvedAt: timestamp,
          approvedBy: doctorName,
          medications: toParsedMedications(editingId),
        });
      } else {
        const docRef = await addDoc(collection(db, 'prescriptions'), {
          patient_id: selectedPatientId,
          doctor_id: doctorId,
          doctor_name: doctorName,
          items: medicineItems,
          medications: summary.medications,
          dosage: summary.dosage,
          duration: summary.duration,
          instructions: summary.instructions,
          ...(symptoms.trim() ? { symptoms: symptoms.trim() } : {}),
          ...(diagnosis.trim() ? { diagnosis: diagnosis.trim() } : {}),
          ...(precautions.trim() ? { precautions: precautions.trim() } : {}),
          ...(medicalAdvice.trim() ? { medical_advice: medicalAdvice.trim() } : {}),
          ...(requiredLabTests.trim() ? { required_lab_tests: requiredLabTests.trim() } : {}),
          fulfillment_preference: fulfillmentPreference,
          supporting_documents: supportingDocs,
          doctor_approved: true,
          approved_by: doctorName,
          approved_at: timestamp,
          created_at: timestamp,
          status: 'active',
          edit_history: [],
        });
        publishApprovedPrescription({
          id: docRef.id,
          patientId: selectedPatientId,
          doctorId,
          doctorName,
          approvedAt: timestamp,
          approvedBy: doctorName,
          medications: toParsedMedications(docRef.id),
        });

        // Automatically route prescription to Pharmacy Staff in real time
        const pInfo = patients.find(p => p.id === selectedPatientId);
        pharmacyOrderService.createOrder({
          patientId: selectedPatientId,
          patientName: pInfo?.full_name || 'Patient',
          patientPhone: pInfo?.phone || 'On file',
          prescriptionId: docRef.id,
          prescribingDoctorId: doctorId,
          prescribingDoctorName: doctorName,
          fulfillmentType: fulfillmentPreference,
          initialStatus: 'pending',
          items: medicineItems.map(m => ({
            medicationName: `${m.medicineName} (${m.dosage})`,
            dosage: `${m.frequency}${m.timing ? ` • ${m.timing}` : ''}`,
            frequency: m.frequency,
            duration: m.duration,
            instructions: [m.instructions, m.foodInteraction ? m.foodInteraction.replace(/_/g, ' ') : '', m.precautions].filter(Boolean).join(' • '),
            quantity: parseInt(m.quantity, 10) || 1,
            unitPrice: 50,
          })),
        });

        // Automatically route required lab tests to Laboratory Staff if entered
        if (requiredLabTests.trim()) {
          partnerService.createRequisition({
            patientId: selectedPatientId,
            patientName: pInfo?.full_name || 'Patient',
            referringDoctorId: doctorId,
            referringDoctorName: doctorName,
            testName: requiredLabTests.trim(),
            doctorInstructions: precautions.trim() || medicalAdvice.trim() || undefined,
            urgency: 'routine',
          });
        }
      }

      resetForm();
      loadData();
    } catch (err: any) {
      console.error('Error saving prescription:', err);
      setFormError(err?.message || 'Unable to save prescription. Please try again.');
    }
  };

  const handleEdit = (pres: Prescription) => {
    const normalized = normalizePrescriptionItems(pres);
    const freqFlags: Record<string, boolean> = {};
    const durFlags: Record<string, boolean> = {};
    for (const item of normalized) {
      if (item.frequency && !FREQUENCY_PRESET_OPTIONS.includes(item.frequency)) {
        freqFlags[item.id] = true;
      }
      if (item.duration && !DURATION_PRESET_OPTIONS.includes(item.duration)) {
        durFlags[item.id] = true;
      }
    }
    setSelectedPatientId(pres.patient_id);
    setMedicineItems(normalized);
    setCustomFreqIds(freqFlags);
    setCustomDurIds(durFlags);
    setEditReason('');
    setFormError(null);
    setEditingId(pres.id);
    // Preserve the prior approval when editing an already-approved prescription
    // instead of forcing a re-approval on every edit.
    setDoctorApproved(pres.doctor_approved === true);
    setIsAdding(true);
  };

  const filteredPrescriptions = prescriptions.filter(
    p =>
      p.patient_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
      p.medications.toLowerCase().includes(searchTerm.toLowerCase())
  );

  if (loading) {
    return (
      <MedicareWaveLoader
        variant="card"
        text="Synchronizing Pharmacy & Medication Records..."
        subtitle="Verifying prescription validity, dosage timings, and dispensary stock"
        className="my-12 min-h-[360px]"
      />
    );
  }

  return (
    <div className="space-y-8 animate-fadeIn relative pb-12">
      <MedicalBackground />

      <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 relative z-10">
        <div>
          <h1 className="text-3xl font-display font-semibold text-[var(--color-ink)] tracking-tight mb-2">
            Pharmacy <span className="text-[var(--color-primary)]">Prescriptions</span>
          </h1>
          <p className="text-[var(--color-muted)] font-medium">
            Issue and manage multi-medicine medication protocols for your patients.
          </p>
        </div>
        {!isAdding && (
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => setShowLabModal(true)}
              className="btn-outline flex items-center gap-2 px-5 py-3 rounded-xl min-h-[44px]"
            >
              <TestTube2 size={18} /> Order Lab Test
            </button>
            <button
              onClick={() => {
                resetForm();
                setIsAdding(true);
              }}
              className="btn-primary flex items-center gap-2 px-6 py-3 rounded-xl shadow-sm min-h-[44px]"
            >
              <Plus size={18} /> Issue Prescription
            </button>
          </div>
        )}
      </div>

      {labNotice && (
        <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs font-semibold flex items-center gap-2 relative z-10">
          <CheckCircle2 size={16} className="shrink-0" />
          <span>{labNotice}</span>
        </div>
      )}

      {isAdding ? (
        <div className="card p-6 sm:p-8 relative z-10 animate-scaleIn border-[var(--color-line)] shadow-2xl">
          <div className="flex items-center justify-between mb-6">
            <h3 className="text-xl font-black text-slate-900 dark:text-white flex items-center gap-3">
              <div className="p-2 bg-blue-50 dark:bg-blue-900/20 rounded-lg text-blue-600">
                <Pill size={20} />
              </div>
              {editingId ? 'Modify Medication Protocol' : 'Issue New Prescription'}
            </h3>
            <button
              type="button"
              onClick={resetForm}
              className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors"
            >
              <X size={24} />
            </button>
          </div>

          {formError && (
            <div className="mb-6 p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/50 flex items-center gap-2.5 text-xs font-semibold text-red-700 dark:text-red-200">
              <AlertCircle size={16} className="shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="space-y-2">
              <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400 ml-1">
                Assigned Patient *
              </label>
              <select
                required
                value={selectedPatientId}
                onChange={e => {
                  setSelectedPatientId(e.target.value);
                  setFormError(null);
                }}
                className="input-field py-3.5 appearance-none"
                disabled={!!editingId}
              >
                <option value="">Select Patient...</option>
                {patients.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.full_name}
                  </option>
                ))}
              </select>
            </div>

            {/* Multi-Medicine Entries */}
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                    Prescribed Medicines ({medicineItems.length})
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Add one or more medicines with complete dosage, frequency, quantity, duration, and instructions.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleAddMedicineRow}
                  className="btn-outline px-4 py-2 text-xs font-semibold flex items-center gap-1.5 shrink-0"
                >
                  <Plus size={14} /> Add Medicine
                </button>
              </div>

              <div className="space-y-4">
                {medicineItems.map((item, idx) => {
                  const isCustomFreq =
                    Boolean(customFreqIds[item.id]) ||
                    Boolean(item.frequency && !FREQUENCY_PRESET_OPTIONS.includes(item.frequency));
                  const isCustomDur =
                    Boolean(customDurIds[item.id]) ||
                    Boolean(item.duration && !DURATION_PRESET_OPTIONS.includes(item.duration));

                  return (
                    <div
                      key={item.id}
                      className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-4"
                    >
                      <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 pb-2.5">
                        <span className="text-xs font-black uppercase tracking-wider text-blue-600 dark:text-blue-400">
                          Medicine #{idx + 1}
                        </span>
                        {medicineItems.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveMedicineRow(item.id)}
                            className="text-xs font-semibold text-red-600 hover:underline flex items-center gap-1"
                          >
                            <Trash2 size={13} /> Remove
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div className="space-y-1.5">
                          <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">
                            Medicine Name *
                          </label>
                          <input
                            required
                            type="text"
                            placeholder="e.g. Amoxicillin"
                            value={item.medicineName}
                            onChange={e => handleUpdateMedicineRow(item.id, { medicineName: e.target.value })}
                            className="input-field py-3"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">
                            Dosage / Strength *
                          </label>
                          <input
                            required
                            type="text"
                            placeholder="e.g. 500mg, 5ml"
                            value={item.dosage}
                            onChange={e => handleUpdateMedicineRow(item.id, { dosage: e.target.value })}
                            className="input-field py-3"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">
                            Quantity *
                          </label>
                          <input
                            required
                            type="text"
                            placeholder="e.g. 10 Tablets, 1 Bottle"
                            value={item.quantity}
                            onChange={e => handleUpdateMedicineRow(item.id, { quantity: e.target.value })}
                            className="input-field py-3"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">
                            Frequency *
                          </label>
                          <select
                            required={!isCustomFreq}
                            value={isCustomFreq ? 'custom' : item.frequency}
                            onChange={e => {
                              if (e.target.value === 'custom') {
                                setCustomFreqIds(prev => ({ ...prev, [item.id]: true }));
                                if (FREQUENCY_PRESET_OPTIONS.includes(item.frequency)) {
                                  handleUpdateMedicineRow(item.id, { frequency: '' });
                                }
                              } else {
                                setCustomFreqIds(prev => ({ ...prev, [item.id]: false }));
                                handleUpdateMedicineRow(item.id, { frequency: e.target.value });
                              }
                            }}
                            className="input-field py-3"
                          >
                            <option value="">Select Frequency...</option>
                            {FREQUENCY_PRESET_OPTIONS.map(opt => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                            <option value="custom">Custom...</option>
                          </select>
                          {isCustomFreq && (
                            <input
                              required
                              type="text"
                              placeholder="Enter custom dosage frequency..."
                              value={item.frequency}
                              onChange={e => handleUpdateMedicineRow(item.id, { frequency: e.target.value })}
                              className="input-field py-2.5 mt-1.5"
                            />
                          )}
                        </div>

                        <div className="space-y-1.5">
                          <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">
                            Duration *
                          </label>
                          <select
                            required={!isCustomDur}
                            value={isCustomDur ? 'custom' : item.duration}
                            onChange={e => {
                              if (e.target.value === 'custom') {
                                setCustomDurIds(prev => ({ ...prev, [item.id]: true }));
                                if (DURATION_PRESET_OPTIONS.includes(item.duration)) {
                                  handleUpdateMedicineRow(item.id, { duration: '' });
                                }
                              } else {
                                setCustomDurIds(prev => ({ ...prev, [item.id]: false }));
                                handleUpdateMedicineRow(item.id, { duration: e.target.value });
                              }
                            }}
                            className="input-field py-3"
                          >
                            <option value="">Select Duration...</option>
                            {DURATION_PRESET_OPTIONS.map(opt => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                            <option value="custom">Custom...</option>
                          </select>
                          {isCustomDur && (
                            <input
                              required
                              type="text"
                              placeholder="Enter custom duration..."
                              value={item.duration}
                              onChange={e => handleUpdateMedicineRow(item.id, { duration: e.target.value })}
                              className="input-field py-2.5 mt-1.5"
                            />
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">
                            Administration Timing
                          </label>
                          <input
                            type="text"
                            placeholder="e.g. 08:00 AM & 08:00 PM"
                            value={item.timing || ''}
                            onChange={e => handleUpdateMedicineRow(item.id, { timing: e.target.value })}
                            className="input-field py-3"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">
                            Food Interaction Guidance
                          </label>
                          <select
                            value={item.foodInteraction || 'after_food'}
                            onChange={e => handleUpdateMedicineRow(item.id, { foodInteraction: e.target.value as FoodInteractionType })}
                            className="input-field py-3"
                          >
                            {FOOD_INTERACTION_OPTIONS.map(opt => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">
                            Precautions & Restrictions
                          </label>
                          <input
                            type="text"
                            placeholder="e.g. Avoid alcohol, monitor blood pressure"
                            value={item.precautions || ''}
                            onChange={e => handleUpdateMedicineRow(item.id, { precautions: e.target.value })}
                            className="input-field py-3"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">
                            Additional Doctor Notes
                          </label>
                          <input
                            type="text"
                            placeholder="Optional clinical notes for pharmacist/patient"
                            value={item.doctorNotes || ''}
                            onChange={e => handleUpdateMedicineRow(item.id, { doctorNotes: e.target.value })}
                            className="input-field py-3"
                          />
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <label className="text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400">
                          Special Instructions *
                        </label>
                        <input
                          required
                          type="text"
                          placeholder="e.g. Take after meals with warm water"
                          value={item.instructions}
                          onChange={e => handleUpdateMedicineRow(item.id, { instructions: e.target.value })}
                          className="input-field py-3"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Structured Consultation Documentation & Supporting Uploads */}
            <div className="p-5 rounded-2xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-700 space-y-4">
              <p className="text-[11px] font-black uppercase tracking-widest text-slate-600 dark:text-slate-300">
                Clinical Consultation Summary & Routing
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Symptoms & Clinical Observations
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Persistent dry cough, mild fever (100.4°F)"
                    value={symptoms}
                    onChange={e => setSymptoms(e.target.value)}
                    className="input-field py-3"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Diagnosis & Treatment Plan
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Acute upper respiratory tract infection"
                    value={diagnosis}
                    onChange={e => setDiagnosis(e.target.value)}
                    className="input-field py-3"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Required Lab Tests (Auto-routes to Lab Portal)
                  </label>
                  <input
                    type="text"
                    placeholder="Optional: e.g. CBC, CRP, Chest X-Ray"
                    value={requiredLabTests}
                    onChange={e => setRequiredLabTests(e.target.value)}
                    className="input-field py-3"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Pharmacy Fulfillment Routing
                  </label>
                  <select
                    value={fulfillmentPreference}
                    onChange={e => setFulfillmentPreference(e.target.value as FulfillmentType)}
                    className="input-field py-3"
                  >
                    <option value="pharmacy_pickup">Takeaway / Pharmacy Pickup</option>
                    <option value="in_hospital_collection">In-Hospital Pharmacy Collection</option>
                    <option value="home_delivery">Home Delivery (Online Order)</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Patient Precautions & Medical Advice
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Rest, hydration, follow up if fever persists > 48 hrs"
                    value={precautions}
                    onChange={e => setPrecautions(e.target.value)}
                    className="input-field py-3"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                    Upload Handwritten Rx / Test Request / Document
                  </label>
                  <div className="flex gap-2 items-center">
                    <select
                      value={docUploadType}
                      onChange={e => setDocUploadType(e.target.value as ConsultationAttachment['docType'])}
                      className="input-field py-2.5 text-xs w-44"
                    >
                      <option value="handwritten_prescription">Handwritten Rx</option>
                      <option value="test_request">Test Request Form</option>
                      <option value="supporting_document">Supporting Record</option>
                    </select>
                    <input
                      type="file"
                      accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                      disabled={uploadingDoc || !selectedPatientId}
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file || !selectedPatientId) return;
                        setUploadingDoc(true);
                        try {
                          const pInfo = patients.find(p => p.id === selectedPatientId);
                          const stored = await processClinicalFileUpload(file, {
                            userId: user?.uid || doctorId || 'doctor',
                            patientId: selectedPatientId,
                            userName: pInfo?.full_name || 'Patient',
                            title: `${docUploadType.replace(/_/g, ' ')} — ${file.name}`,
                            reportType: 'Consultation Document',
                            uploadedByRole: 'doctor',
                            uploadedById: user?.uid || doctorId || 'doctor',
                          });
                          setSupportingDocs(prev => [
                            ...prev,
                            {
                              id: stored.id || `doc-${Date.now().toString(36)}`,
                              title: stored.title || file.name,
                              fileName: file.name,
                              fileUrl: stored.url || '',
                              docType: docUploadType,
                              uploadedAt: new Date().toISOString(),
                            },
                          ]);
                        } finally {
                          setUploadingDoc(false);
                        }
                      }}
                      className="flex-1 text-xs text-slate-500"
                    />
                  </div>
                  {supportingDocs.length > 0 && (
                    <p className="text-[11px] font-semibold text-emerald-600">
                      {supportingDocs.length} supporting document(s) attached.
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Consolidated Prescription Preview */}
            {medicineItems.some(m => m.medicineName.trim()) && (
              <div className="p-4 rounded-2xl bg-blue-50/40 dark:bg-blue-950/20 border border-blue-100 dark:border-blue-900/40 space-y-2">
                <p className="text-[10px] font-black uppercase tracking-widest text-blue-600 dark:text-blue-400">
                  Consolidated Prescription Summary ({medicineItems.length} Medicine{medicineItems.length > 1 ? 's' : ''})
                </p>
                <div className="divide-y divide-blue-100 dark:divide-blue-900/30">
                  {medicineItems.map((m, idx) => (
                    <div key={m.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-slate-900 dark:text-white">
                        {idx + 1}. {m.medicineName || 'Untitled'} {m.dosage ? `(${m.dosage})` : ''}
                      </span>
                      <span className="text-slate-600 dark:text-slate-300">
                        {m.frequency || '—'} • {m.quantity || '—'} • {m.duration || '—'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {editingId && (
              <div className="space-y-2 p-4 bg-amber-50 dark:bg-amber-900/10 border border-amber-100 dark:border-amber-900/20 rounded-2xl">
                <label className="text-[10px] font-black uppercase tracking-widest text-amber-600 ml-1">
                  Reason for Modification *
                </label>
                <input
                  required
                  type="text"
                  placeholder="Why is this medication protocol being updated?"
                  value={editReason}
                  onChange={e => setEditReason(e.target.value)}
                  className="input-field py-3 border-amber-200 focus:border-amber-500 focus:ring-amber-500/20"
                />
              </div>
            )}

            {/* Mandatory Doctor Approval Gate */}
            <label className="flex items-start gap-3 p-4 rounded-2xl border border-[var(--color-primary)]/40 bg-[var(--color-primary-subtle)]/60 cursor-pointer">
              <input
                type="checkbox"
                checked={doctorApproved}
                onChange={(e) => {
                  setDoctorApproved(e.target.checked);
                  if (e.target.checked) setFormError(null);
                }}
                className="mt-0.5 w-5 h-5 accent-[var(--color-primary)] shrink-0 cursor-pointer"
                required
              />
              <span className="text-xs text-[var(--color-ink)] leading-relaxed">
                <strong className="font-semibold">Mandatory Doctor Approval:</strong> I confirm these medications, dosages, and instructions are clinically reviewed and approved. Upon submission, this prescription will appear immediately on the patient portal and medication schedule in real time.
              </span>
            </label>

            <div className="flex justify-end gap-4 pt-4 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={resetForm}
                className="btn-outline px-8 py-3 rounded-xl font-black uppercase tracking-widest text-[10px]"
              >
                Discard
              </button>
              <button
                type="submit"
                disabled={!doctorApproved}
                className="btn-primary px-8 py-3 rounded-xl font-black uppercase tracking-widest text-[10px] shadow-lg disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Save size={16} className="inline mr-2" />
                {editingId ? 'Approve & Update Protocol' : 'Approve & Publish Prescription'}
              </button>
            </div>
          </form>
        </div>
      ) : (
        <>
          <div className="flex flex-col md:flex-row gap-4 relative z-10">
            <div className="flex-1 relative">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
              <input
                type="text"
                placeholder="Search by patient name or medication..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                className="input-field pl-12 py-4 shadow-sm w-full"
              />
            </div>
          </div>

          {filteredPrescriptions.length === 0 ? (
            <div className="card p-20 text-center relative z-10">
              <div className="bg-slate-50 dark:bg-slate-800 w-20 h-20 rounded-[2rem] flex items-center justify-center mx-auto mb-6 text-slate-300">
                <Pill size={40} />
              </div>
              <h3 className="text-xl font-bold text-slate-800 dark:text-white mb-2">No Active Prescriptions</h3>
              <p className="text-slate-500 dark:text-slate-400">You haven't issued any medication protocols yet.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-6 relative z-10">
              {filteredPrescriptions.map(pres => {
                const items = normalizePrescriptionItems(pres);
                return (
                  <div
                    key={pres.id}
                    className="card p-0 overflow-hidden group hover:border-[var(--color-primary)] transition-all duration-300"
                  >
                    <div className="flex flex-col md:flex-row">
                      <div className="md:w-64 p-8 bg-slate-50/50 dark:bg-slate-800/50 border-b md:border-b-0 md:border-r border-slate-100 dark:border-slate-700 flex flex-col items-center justify-center text-center">
                        <div className="w-16 h-16 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 rounded-2xl flex items-center justify-center mb-4 shadow-inner">
                          <Pill size={32} />
                        </div>
                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Status</p>
                        <div
                          className={`px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest ${
                            pres.status === 'active' ? 'bg-emerald-50 text-emerald-600' : 'bg-red-50 text-red-600'
                          }`}
                        >
                          {pres.status}
                        </div>
                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mt-6 mb-1">
                          Authorized On
                        </p>
                        <p className="text-sm font-black text-slate-900 dark:text-white">
                          {new Date(pres.created_at).toLocaleDateString()}
                        </p>
                      </div>

                      <div className="flex-1 p-8">
                        <div className="flex flex-col md:flex-row md:items-start justify-between gap-6 mb-6">
                          <div>
                            <h3 className="text-2xl font-black text-slate-900 dark:text-white tracking-tight">
                              {pres.patient_name}
                            </h3>
                            <p className="text-sm font-bold text-blue-600 uppercase tracking-widest mt-1">
                              {items.length} Medicine{items.length > 1 ? 's' : ''} Prescribed
                            </p>
                          </div>
                          <div className="flex gap-2">
                            <button
                              onClick={() => handleEdit(pres)}
                              className="p-3 bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-700 text-slate-400 hover:text-blue-600 rounded-xl shadow-sm transition-all"
                              title="Edit Protocol"
                            >
                              <Edit2 size={20} />
                            </button>
                            <button
                              onClick={() => setShowHistoryId(showHistoryId === pres.id ? null : pres.id)}
                              className={`p-3 border border-slate-100 dark:border-slate-700 rounded-xl shadow-sm transition-all ${
                                showHistoryId === pres.id
                                  ? 'bg-blue-600 text-white border-blue-600'
                                  : 'bg-white dark:bg-slate-800 text-slate-400 hover:text-blue-600'
                              }`}
                              title="View Audit Log"
                            >
                              <History size={20} />
                            </button>
                          </div>
                        </div>

                        <div className="space-y-3">
                          {items.map((item, idx) => (
                            <div
                              key={item.id || idx}
                              className="p-4 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-100 dark:border-slate-700 space-y-2"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-sm font-black text-slate-900 dark:text-white">
                                  {idx + 1}. {item.medicineName}
                                  {item.dosage ? ` • ${item.dosage}` : ''}
                                </p>
                                {item.quantity && (
                                  <span className="text-xs font-bold text-blue-600 dark:text-blue-400">
                                    Qty: {item.quantity}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                                {item.frequency} • Duration: {item.duration}
                              </p>
                              <p className="text-xs text-slate-500 dark:text-slate-400 italic">
                                "{item.instructions}"
                              </p>
                            </div>
                          ))}
                        </div>

                        {showHistoryId === pres.id && (
                          <div className="mt-8 pt-8 border-t border-slate-100 dark:border-slate-800 animate-fadeIn">
                            <h4 className="text-sm font-black text-slate-900 dark:text-white uppercase tracking-widest mb-4 flex items-center gap-2">
                              <History size={16} className="text-blue-600" /> Protocol Audit Log
                            </h4>
                            <div className="space-y-4">
                              {pres.edit_history && pres.edit_history.length > 0 ? (
                                pres.edit_history.map((h, idx) => (
                                  <div
                                    key={idx}
                                    className="p-4 bg-blue-50/30 dark:bg-blue-900/10 border-l-4 border-blue-500 rounded-r-2xl"
                                  >
                                    <div className="flex items-center justify-between mb-2">
                                      <span className="text-[10px] font-black text-blue-600 uppercase tracking-widest">
                                        Modification #{idx + 1}
                                      </span>
                                      <span className="text-[10px] font-bold text-slate-400">
                                        {new Date(h.updated_at).toLocaleString()}
                                      </span>
                                    </div>
                                    <p className="text-sm font-bold text-slate-900 dark:text-white mb-2">
                                      Reason: {h.reason}
                                    </p>
                                    <div className="grid grid-cols-2 gap-2 text-[10px] font-medium text-slate-500">
                                      <p>Prev Meds: {h.previous_data.medications}</p>
                                      <p>Prev Dosage: {h.previous_data.dosage}</p>
                                    </div>
                                  </div>
                                ))
                              ) : (
                                <p className="text-xs font-bold text-slate-400 italic">
                                  No modifications recorded for this protocol.
                                </p>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
      <OrderLabTestModal
        isOpen={showLabModal}
        onClose={() => setShowLabModal(false)}
        patients={patients}
        loadingPatients={loading}
        referringDoctorId={doctorId || user?.uid || 'doc-1'}
        referringDoctorName={doctorName || 'Doctor'}
        onSubmitted={(req) => {
          const labSuffix = req.assignedLabName ? ` • Assigned to ${req.assignedLabName}` : '';
          setLabNotice(`Lab test request (${req.id}) sent for ${req.patientName}${labSuffix}.`);
          setTimeout(() => setLabNotice(null), 5000);
        }}
      />
    </div>
  );
}
