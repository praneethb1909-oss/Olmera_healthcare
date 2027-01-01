import React, { useState, useMemo, useRef, useEffect } from 'react';
import { addDoc, collection, onSnapshot, query, where } from 'firebase/firestore';
import { db, isFirebaseConfigured } from '../lib/firebase';
import {
  Pill, Clock, Calendar, CheckCircle2, XCircle, AlertTriangle,
  Camera, Plus, Shield,
  FileText, Trash2, AlertCircle, FileUp, Award, Bell, Lock, Unlock, Settings, RotateCcw, Coins, Check
} from 'lucide-react';
import {
  checkDrugInteractions,
  ParsedMedication
} from '../services/ai/prescriptionParser';
import {
  processPrescriptionDocument,
  EditablePrescriptionItem,
  OcrExtractionResult
} from '../services/ai/prescriptionOcrEngine';
import { useAuth } from '../contexts/AuthContext';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import { PharmacyOrderModal } from './clinical/PharmacyOrderModal';
import { pharmacyOrderService, PharmacyOrder } from '../services/clinical/pharmacyOrderService';
import {
  DoseSlot,
  DoseTimeWindows,
  IntakeStatus,
  MedicationIntakeLog,
  computePeriodCompletion,
  countScheduledDoses,
  evaluateDoseWindow,
  evaluateDualReminders,
  getApprovedPrescriptionsForPatient,
  getDailyPointsHistory,
  getDoseTimeWindows,
  getIntakeLogs,
  getLocalDateKey,
  getMedicationDaysRemaining,
  isMedicationActive,
  publishApprovedPrescription,
  recordMedicationIntake,
  resetDoseTimeWindows,
  saveDoseTimeWindows,
  subscribeMedicationSync,
} from '../services/clinical/medicationRewardsService';

export function SmartMedicationSchedule() {
  const { user } = useAuth();
  const [pharmacyOrders, setPharmacyOrders] = useState<PharmacyOrder[]>([]);
  const [medications, setMedications] = useState<ParsedMedication[]>([]);

  useEffect(() => {
    if (!user?.uid) return;
    const loadOrders = () => {
      setPharmacyOrders(pharmacyOrderService.getOrdersForPatient(user.uid));
    };
    loadOrders();
    return pharmacyOrderService.subscribeOrders(loadOrders);
  }, [user?.uid]);

  useEffect(() => {
    const pid = user?.uid;
    const loadLocalApproved = () => {
      const localApproved = getApprovedPrescriptionsForPatient(pid).flatMap((r) => r.medications);
      setMedications(localApproved);
    };
    loadLocalApproved();
    const unsubLocal = subscribeMedicationSync(() => {
      loadLocalApproved();
      setSyncTick((t) => t + 1);
    });

    if (!pid || !isFirebaseConfigured) {
      return unsubLocal;
    }

    const q = query(collection(db, 'prescriptions'), where('patient_id', '==', pid));
    const unsubSnap = onSnapshot(
      q,
      (snap) => {
        const mapped: ParsedMedication[] = [];
        snap.docs.forEach((docSnap) => {
          const data = docSnap.data();
          if (data.status === 'cancelled') return;
          // Hide only prescriptions that are explicitly unapproved, unless the
          // patient verified them through the OCR review flow.
          if (data.doctor_approved === false && data.user_verified !== true) return;
          const drName = data.doctor_name || data.approved_by || 'Attending Physician';
          const createdDate = data.created_at ? String(data.created_at).slice(0, 10) : undefined;
          const items = Array.isArray(data.items) ? data.items : [];

          if (items.length > 0) {
            items.forEach((item: any, idx: number) => {
              const freq = String(item.frequency || 'Once daily');
              const lowerFreq = freq.toLowerCase();
              const slots: ('morning' | 'afternoon' | 'evening' | 'night')[] = [];
              const times: string[] = [];
              if (lowerFreq.includes('morning') || lowerFreq.includes('1-0-0') || lowerFreq.includes('once')) {
                slots.push('morning');
                times.push('08:00');
              }
              if (lowerFreq.includes('twice') || lowerFreq.includes('1-0-1') || lowerFreq.includes('bd')) {
                if (!slots.includes('morning')) { slots.push('morning'); times.push('08:00'); }
                slots.push('night');
                times.push('20:30');
              }
              if (lowerFreq.includes('thrice') || lowerFreq.includes('1-1-1') || lowerFreq.includes('tds')) {
                slots.splice(0, slots.length, 'morning', 'afternoon', 'night');
                times.splice(0, times.length, '08:00', '13:00', '20:30');
              }
              if (lowerFreq.includes('night') || lowerFreq.includes('bedtime') || lowerFreq.includes('0-0-1')) {
                if (!slots.includes('night')) { slots.push('night'); times.push('20:30'); }
              }
              if (slots.length === 0) {
                slots.push('morning');
                times.push('08:00');
              }

              const durMatch = String(item.duration || '7 days').match(/\d+/);
              const durationDays = durMatch ? Number(durMatch[0]) : 7;

              mapped.push({
                id: `${docSnap.id}-${item.id || idx}`,
                name: item.medicineName || 'Prescribed Medication',
                dosage: item.dosage || 'As directed',
                form: 'tablet',
                frequency: freq,
                timing: String(item.instructions || '').toLowerCase().includes('before')
                  ? 'before_food'
                  : 'after_food',
                scheduleSlots: slots,
                defaultTimes: times,
                durationDays,
                instructions: item.instructions || 'Take as prescribed by your physician.',
                prescribingDoctor: drName,
                prescribedDate: createdDate,
              });
            });
          } else if (data.medications) {
            mapped.push({
              id: docSnap.id,
              name: String(data.medications),
              dosage: String(data.dosage || 'As directed'),
              form: 'tablet',
              frequency: 'As prescribed',
              timing: 'after_food',
              scheduleSlots: ['morning'],
              defaultTimes: ['08:00'],
              durationDays: 7,
              instructions: String(data.instructions || 'Follow physician instructions.'),
              prescribingDoctor: drName,
              prescribedDate: createdDate,
            });
          }
        });

        const localApproved = getApprovedPrescriptionsForPatient(pid).flatMap((r) => r.medications);
        const merged = [...localApproved];
        for (const m of mapped) {
          const idx = merged.findIndex((x) => x.id === m.id);
          if (idx === -1) {
            merged.push(m);
          } else {
            // Firestore is authoritative: apply doctor-updated content over the
            // stale local cache entry instead of keeping the old values.
            merged[idx] = m;
          }
        }
        setMedications(merged);
      },
      (err) => {
        console.warn('[SmartMedicationSchedule] Firestore prescriptions listener fallback:', err);
      }
    );

    return () => {
      unsubLocal();
      unsubSnap();
    };
  }, [user?.uid]);

  const patientId = user?.uid || 'guest';
  const [sectionView, setSectionView] = useState<'schedule' | 'points'>('schedule');
  const [activeSlot, setActiveSlot] = useState<'all' | 'morning' | 'afternoon' | 'night'>('all');
  const [syncTick, setSyncTick] = useState(0);
  const [clockNow, setClockNow] = useState(() => new Date());
  const [doseWindows, setDoseWindows] = useState<DoseTimeWindows>(() => getDoseTimeWindows());
  const [windowDraft, setWindowDraft] = useState<DoseTimeWindows>(() => getDoseTimeWindows());
  const [showWindowConfig, setShowWindowConfig] = useState(false);
  const [windowError, setWindowError] = useState<string | null>(null);
  const [showScannerModal, setShowScannerModal] = useState(false);
  const [showPharmacyModal, setShowPharmacyModal] = useState(false);

  // Refresh reminder & lock window every 30 seconds
  useEffect(() => {
    const timer = setInterval(() => setClockNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // Keep windows synchronized when updated from another tab/session
  useEffect(() => {
    const next = getDoseTimeWindows();
    setDoseWindows(next);
    setWindowDraft(next);
  }, [syncTick]);

  const todayKey = getLocalDateKey(clockNow);
  const intakeLogs = useMemo(() => {
    void syncTick;
    return getIntakeLogs(patientId);
  }, [patientId, syncTick]);

  const activeMedications = useMemo(
    () => medications.filter((m) => isMedicationActive(m, clockNow)),
    [medications, clockNow]
  );

  const closedCourseCount = medications.length - activeMedications.length;

  const dualReminders = useMemo(
    () => evaluateDualReminders(activeMedications, intakeLogs, clockNow, doseWindows),
    [activeMedications, intakeLogs, clockNow, doseWindows]
  );

  const slotWindowStatus = useMemo(
    () => ({
      morning: evaluateDoseWindow('morning', doseWindows, clockNow),
      afternoon: evaluateDoseWindow('afternoon', doseWindows, clockNow),
      night: evaluateDoseWindow('night', doseWindows, clockNow),
    }),
    [doseWindows, clockNow]
  );

  const scheduledDoseCount = useMemo(
    () => countScheduledDoses(activeMedications, 'all'),
    [activeMedications]
  );

  const pointsHistory = useMemo(() => {
    void syncTick;
    return getDailyPointsHistory(patientId, scheduledDoseCount);
  }, [patientId, scheduledDoseCount, syncTick]);

  const periodCompletion = useMemo(
    () => computePeriodCompletion(activeMedications, intakeLogs, activeSlot, todayKey),
    [activeMedications, intakeLogs, activeSlot, todayKey]
  );

  const logForMedSlot = (medId: string, slot: DoseSlot): MedicationIntakeLog | undefined =>
    intakeLogs.find((l) => l.dateKey === todayKey && l.medicationId === medId && l.slot === slot);

  const resolveCardSlot = (med: ParsedMedication): DoseSlot => {
    if (activeSlot !== 'all' && med.scheduleSlots.includes(activeSlot)) return activeSlot;
    const firstValid = (med.scheduleSlots || []).find(
      (s): s is DoseSlot => s === 'morning' || s === 'afternoon' || s === 'night'
    );
    return firstValid || 'morning';
  };

  // Real OCR Upload & Review States
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [filePreviewUrl, setFilePreviewUrl] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanStage, setScanStage] = useState<string>('');
  const [scanProgress, setScanProgress] = useState<number>(0);
  const [ocrResult, setOcrResult] = useState<OcrExtractionResult | null>(null);
  const [reviewItems, setReviewItems] = useState<EditablePrescriptionItem[]>([]);
  const [currentStep, setCurrentStep] = useState<'upload' | 'review'>('upload');
  const [approvalNotice, setApprovalNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Check drug interactions across all current scheduled medications
  const interactions = useMemo(() => {
    const medNames = medications.map(m => m.name);
    return checkDrugInteractions(medNames);
  }, [medications]);

  // Check drug interactions within newly extracted review items
  const reviewInteractions = useMemo(() => {
    const medNames = [
      ...medications.map(m => m.name),
      ...reviewItems.map(m => m.name)
    ];
    return checkDrugInteractions(medNames);
  }, [medications, reviewItems]);

  // Calculate adherence percentage from live timestamped intake logs
  const adherenceStats = useMemo(() => {
    const today = pointsHistory.todayRecord;
    const total = today.totalScheduled || 0;
    const taken = today.takenCount;
    const pct = total === 0 ? 100 : Math.min(100, Math.round((taken / total) * 100));
    return { taken, total, pct };
  }, [pointsHistory]);

  const handleLogIntake = (
    med: ParsedMedication,
    slot: DoseSlot,
    status: IntakeStatus
  ) => {
    setWindowError(null);
    try {
      recordMedicationIntake({
        patientId,
        medicationId: med.id,
        medicationName: med.name,
        prescribedDosage: med.dosage,
        slot,
        status,
        dateKey: todayKey,
        now: new Date(),
        windows: doseWindows,
        enforceTimeWindow: true,
      });
      setSyncTick((t) => t + 1);
      setApprovalNotice(
        status === 'taken'
          ? `Logged ${med.name} (${med.dosage}) for ${slot} • +1.0 point earned.`
          : `Marked ${med.name} (${slot}) as missed • 0 points.`
      );
    } catch (err) {
      // Re-sync in case a concurrent tab or race condition already recorded this dose
      setSyncTick((t) => t + 1);
      setWindowError(
        err instanceof Error ? err.message : 'Unable to log this medication dose right now.'
      );
    }
  };

  const handleSaveTimeWindows = (e: React.FormEvent) => {
    e.preventDefault();
    setWindowError(null);
    try {
      const saved = saveDoseTimeWindows(windowDraft);
      setDoseWindows(saved);
      setWindowDraft(saved);
      setShowWindowConfig(false);
      setApprovalNotice('Medication dose time windows updated across your sessions.');
    } catch (err) {
      setWindowError(err instanceof Error ? err.message : 'Failed to save time windows.');
    }
  };

  const handleResetTimeWindows = () => {
    setWindowError(null);
    const defaults = resetDoseTimeWindows();
    setDoseWindows(defaults);
    setWindowDraft(defaults);
    setApprovalNotice('Medication dose time windows reset to defaults.');
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      processSelectedFile(files[0]);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      processSelectedFile(e.dataTransfer.files[0]);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
  };

  const processSelectedFile = (file: File) => {
    const allowed = ['image/jpeg', 'image/png', 'image/jpg', 'application/pdf'];
    const isExtensionMatch = /\.(jpe?g|png|pdf)$/i.test(file.name);

    if (!allowed.includes(file.type) && !isExtensionMatch) {
      alert('Unsupported file format. Please upload a JPG, JPEG, PNG image or a PDF document.');
      return;
    }

    setSelectedFile(file);
    if (file.type.startsWith('image/')) {
      const url = URL.createObjectURL(file);
      setFilePreviewUrl(url);
    } else {
      setFilePreviewUrl(null);
    }
  };

  const handleRunOcrExtraction = async () => {
    if (!selectedFile) return;

    setScanning(true);
    setScanProgress(15);
    setScanStage('Ingesting clinical file and initializing OCR engine...');

    try {
      await new Promise(r => setTimeout(r, 400));
      setScanProgress(45);
      setScanStage(
        selectedFile.type === 'application/pdf' || selectedFile.name.endsWith('.pdf')
          ? 'Reading PDF document text streams & structure...'
          : 'Processing image contrast, grayscale and character segmentation...'
      );

      const result = await processPrescriptionDocument(selectedFile);

      setScanProgress(80);
      setScanStage('Extracting medicine names, dosages, frequencies & instructions...');
      await new Promise(r => setTimeout(r, 400));

      setOcrResult(result);
      setReviewItems(result.extractedMedications);
      setScanProgress(100);
      setScanStage('Extraction complete! Awaiting clinical approval.');
      setCurrentStep('review');
    } catch (err) {
      console.error('Prescription OCR extraction error:', err);
      alert('Unable to extract text from this document. Please verify the file is legible and try again.');
    } finally {
      setScanning(false);
    }
  };

  const handleUpdateItem = (index: number, field: keyof EditablePrescriptionItem, value: any) => {
    setReviewItems(prev => {
      const updated = [...prev];
      updated[index] = { ...updated[index], [field]: value };
      return updated;
    });
  };

  const handleRemoveItem = (index: number) => {
    setReviewItems(prev => prev.filter((_, i) => i !== index));
  };

  const handleAddBlankItem = () => {
    const newItem: EditablePrescriptionItem = {
      id: `manual-item-${Date.now()}`,
      name: '',
      dosage: '500 mg',
      frequency: 'Once daily (Morning 1-0-0)',
      form: 'tablet',
      timing: 'after_food',
      scheduleSlots: ['morning'],
      defaultTimes: ['08:00'],
      durationDays: 14,
      instructions: 'Take with full glass of water after meals.',
      prescribingDoctor: 'Dr. S. Rao'
    };
    setReviewItems(prev => [...prev, newItem]);
  };

  // MANDATORY USER APPROVAL GATE — persists permanently to Firestore + local sync cache
  const handleApprovePrescription = async () => {
    if (reviewItems.length === 0) {
      alert('Please add at least one medication before approving.');
      return;
    }

    // Validate that names are not empty
    const invalidItem = reviewItems.find(item => !item.name.trim());
    if (invalidItem) {
      alert('Please provide a medicine name for all items before approving.');
      return;
    }

    const timestamp = new Date().toISOString();
    const todayIso = timestamp.slice(0, 10);
    const doctorName =
      ocrResult?.prescribingDoctor ||
      reviewItems[0]?.prescribingDoctor ||
      'Verified Specialist';

    let rxId = `ocr-rx-${Date.now()}`;
    const formattedItems = reviewItems.map((item, idx) => ({
      id: item.id || `item-${idx}`,
      medicineName: item.name.trim(),
      dosage: item.dosage.trim(),
      frequency: item.frequency,
      duration: `${item.durationDays || 7} days`,
      instructions: item.instructions.trim(),
      timing: item.timing,
    }));

    // 1. Persist permanently to Firestore so medicines survive refresh, logout, and login
    let savedRemotely = false;
    if (user?.uid && isFirebaseConfigured) {
      try {
        const docRef = await addDoc(collection(db, 'prescriptions'), {
          patient_id: user.uid,
          doctor_id: 'ocr_verified',
          doctor_name: doctorName,
          items: formattedItems,
          medications: formattedItems.map((i) => i.medicineName).join(', '),
          dosage: formattedItems.map((i) => i.dosage).join(', '),
          duration: formattedItems.map((i) => i.duration).join(', '),
          instructions: formattedItems.map((i) => i.instructions).join(' | '),
          // OCR-uploaded prescriptions are verified by the patient through the
          // review flow, not approved by a doctor.
          doctor_approved: false,
          user_verified: true,
          approved_by: doctorName,
          approved_at: timestamp,
          created_at: timestamp,
          status: 'active',
          source: 'ocr_upload',
        });
        rxId = docRef.id;
        savedRemotely = true;
      } catch (err) {
        console.warn('[SmartMedicationSchedule] Firestore OCR prescription save failed, saving locally:', err);
      }
    }

    // 2. Convert reviewed items into ParsedMedication format using stable persistent IDs
    const newMeds: ParsedMedication[] = reviewItems.map((item, idx) => ({
      id: `${rxId}-${item.id || idx}`,
      name: item.name.trim(),
      dosage: item.dosage.trim(),
      form: item.form,
      frequency: item.frequency,
      timing: item.timing,
      scheduleSlots: item.scheduleSlots,
      defaultTimes: item.defaultTimes,
      durationDays: item.durationDays,
      instructions: item.instructions.trim(),
      prescribingDoctor: item.prescribingDoctor || doctorName,
      prescribedDate: todayIso,
    }));

    // 3. Publish to persistent local cache & broadcast real-time sync to Dashboard & tabs
    publishApprovedPrescription({
      id: rxId,
      patientId,
      doctorId: 'ocr_verified',
      doctorName,
      approvedAt: timestamp,
      approvedBy: doctorName,
      medications: newMeds,
    });

    setMedications((prev) => {
      const next = [...prev];
      for (const m of newMeds) {
        if (!next.some((x) => x.id === m.id)) next.push(m);
      }
      return next;
    });
    setSyncTick((t) => t + 1);
    setApprovalNotice(
      savedRemotely
        ? `Saved ${newMeds.length} medicine${newMeds.length > 1 ? 's' : ''} permanently to your account and daily schedule.`
        : `Saved ${newMeds.length} medicine${newMeds.length > 1 ? 's' : ''} to your daily schedule.`
    );

    // Reset modal state
    handleCloseModal();

    setTimeout(() => {
      setApprovalNotice(null);
    }, 6000);
  };

  const handleCloseModal = () => {
    setShowScannerModal(false);
    setSelectedFile(null);
    if (filePreviewUrl) {
      URL.revokeObjectURL(filePreviewUrl);
      setFilePreviewUrl(null);
    }
    setScanning(false);
    setScanStage('');
    setScanProgress(0);
    setOcrResult(null);
    setReviewItems([]);
    setCurrentStep('upload');
  };

  const filteredMeds = activeMedications.filter(med => {
    if (activeSlot === 'all') return true;
    return med.scheduleSlots.includes(activeSlot);
  });

  return (
    <div className="space-y-6 animate-fadeIn font-ui text-[var(--color-ink)]">

      {/* Approval Success Banner */}
      {approvalNotice && (
        <div className="p-4 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800 rounded-2xl flex items-center justify-between text-emerald-900 dark:text-emerald-200 text-xs sm:text-sm animate-fadeIn">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />
            <span>{approvalNotice}</span>
          </div>
          <button
            onClick={() => setApprovalNotice(null)}
            className="text-emerald-700 hover:text-emerald-900 text-xs font-semibold px-2"
          >
            ✕
          </button>
        </div>
      )}

      {/* Top Header Card */}
      <div className="card p-6 sm:p-8 bg-[var(--color-surface)] border-[var(--color-line)] rounded-3xl shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-2 px-3 py-1 bg-[var(--color-surface-subtle)] rounded-full text-xs font-semibold text-[var(--color-primary)] border border-[var(--color-line)] mb-2">
            <Pill size={14} /> Smart Prescription & Dosage Engine
          </div>
          <h2 className="text-2xl sm:text-3xl font-display font-semibold text-[var(--color-ink)]">
            Daily Medication Schedule
          </h2>
          <p className="text-xs sm:text-sm text-[var(--color-muted)] max-w-xl">
            Upload prescription images or PDF documents. Optical OCR extracts medicines, dosages, and schedules for your review and explicit approval.
          </p>
        </div>

        {/* Adherence Ring & Points Summary Card */}
        <div className="flex items-center gap-4 p-4 bg-[var(--color-surface-subtle)] border border-[var(--color-line)] rounded-2xl">
          <div className="w-14 h-14 rounded-full border-4 border-[var(--color-primary)] flex items-center justify-center font-display font-semibold text-lg text-[var(--color-primary)] shrink-0">
            {adherenceStats.pct}%
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--color-muted)]">Today's Adherence</p>
            <p className="text-sm font-semibold text-[var(--color-ink)]">
              {adherenceStats.taken} of {adherenceStats.total} Doses Confirmed
            </p>
            <p className="text-xs font-semibold text-[var(--color-primary)] mt-0.5 tabular-nums inline-flex items-center gap-1.5">
              <Coins size={14} className="text-amber-500 shrink-0" aria-hidden="true" />
              <span>{pointsHistory.todayRecord.totalPoints} pts today • {pointsHistory.totalLifetimePoints} total coins</span>
            </p>
            {closedCourseCount > 0 && (
              <p className="text-[10px] text-[var(--color-muted)] mt-0.5">
                {closedCourseCount} completed course{closedCourseCount > 1 ? 's' : ''} closed &amp; hidden
              </p>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                onClick={() => setShowPharmacyModal(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-[var(--color-primary)] text-white text-xs font-semibold rounded-xl hover:opacity-90 shadow-sm transition-all min-h-[38px]"
              >
                <Pill size={13} />
                <span>Order Medicines</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const lines = [
                    'OLMERA HEALTHCARE - PRESCRIPTION HISTORY',
                    `Patient: ${user?.displayName || user?.email || 'Patient'}`,
                    `Exported: ${new Date().toLocaleString()}`,
                    '----------------------------------------',
                    ...medications.map((m, i) =>
                      `${i + 1}. ${m.name} (${m.dosage})\n   Frequency: ${m.frequency} | Timing: ${m.defaultTimes?.join(', ') || 'As directed'} | Food: ${m.timing.replace('_', ' ')}\n   Duration: ${m.durationDays} days | Doctor: ${m.prescribingDoctor || 'Attending Physician'}\n   Instructions: ${m.instructions}`
                    ),
                  ].join('\n\n');
                  const blob = new Blob([lines], { type: 'text/plain;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `olmera-prescriptions-${new Date().toISOString().slice(0, 10)}.txt`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)] text-xs font-semibold rounded-xl hover:bg-[var(--color-surface-subtle)] transition-all min-h-[38px]"
              >
                <FileText size={13} />
                <span>Download Rx History</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Live Pharmacy Order & Availability Tracking */}
      {pharmacyOrders.length > 0 && (
        <div className="card p-5 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--color-primary)]">
              Live Pharmacy Fulfillment & Order Tracking ({pharmacyOrders.length})
            </h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {pharmacyOrders.slice(0, 4).map(order => (
              <div
                key={order.id}
                className="p-3.5 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-xs space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--color-ink)]">Order #{order.id}</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-[var(--color-primary-subtle)] text-[var(--color-primary)]">
                    {(order.status || 'pending').replace(/_/g, ' ')}
                  </span>
                </div>
                <p className="text-[var(--color-muted)]">
                  {order.items.length} item(s) • {String(order.fulfillmentType).replace(/_/g, ' ')} • Payment: {(order.paymentStatus || 'pending').replace(/_/g, ' ')}
                </p>
                {order.availabilityStatus && order.availabilityStatus !== 'pending_check' && (
                  <p className="text-[11px] font-medium text-[var(--color-ink)]">
                    Stock Check: {order.availabilityStatus.replace(/_/g, ' ')}
                  </p>
                )}
                {order.pickupOtp && order.status !== 'fulfilled' && (
                  <p className="text-[11px] font-mono font-bold text-[var(--color-primary)]">
                    Collection OTP: {order.pickupOtp}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Drug-Drug Interaction Safety Alert (if detected) */}
      {interactions.length > 0 && (
        <div className="p-4 bg-amber-50 dark:bg-amber-950/30 border-2 border-amber-400 dark:border-amber-700/60 rounded-2xl space-y-2">
          <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300 font-semibold text-sm">
            <AlertTriangle size={18} />
            <span>Clinical Drug Interaction Notice ({interactions.length} Found)</span>
          </div>
          {interactions.map((int, i) => (
            <div key={i} className="text-xs text-amber-900 dark:text-amber-200 pl-6 border-l-2 border-amber-300 dark:border-amber-600 ml-2 py-1">
              <p><strong>Interaction:</strong> {int.drugs[0].toUpperCase()} + {int.drugs[1].toUpperCase()}</p>
              <p className="text-amber-800/90 dark:text-amber-300/90">{int.description}</p>
              <p className="italic mt-0.5 text-[11px]"><strong>Guidance:</strong> {int.clinicalAction}</p>
            </div>
          ))}
        </div>
      )}

      {/* Section Toggle: Schedule vs Points History Dashboard */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex p-1 bg-[var(--color-surface-subtle)] rounded-xl border border-[var(--color-line)] text-xs font-semibold" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={sectionView === 'schedule'}
            onClick={() => setSectionView('schedule')}
            className={`px-4 py-2 rounded-lg min-h-[40px] transition-all inline-flex items-center gap-1.5 ${
              sectionView === 'schedule'
                ? 'bg-[var(--color-surface)] text-[var(--color-primary)] shadow-sm'
                : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
            }`}
          >
            <Pill size={14} /> Daily Schedule
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sectionView === 'points'}
            onClick={() => setSectionView('points')}
            className={`px-4 py-2 rounded-lg min-h-[40px] transition-all inline-flex items-center gap-1.5 ${
              sectionView === 'points'
                ? 'bg-[var(--color-surface)] text-[var(--color-primary)] shadow-sm'
                : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
            }`}
          >
            <Award size={14} /> Points History ({pointsHistory.totalLifetimePoints} pts)
          </button>
        </div>

        {/* Period Completion Indicator & Time Config Toggle */}
        <div className="flex flex-wrap items-center gap-2">
          {periodCompletion.complete && (
            <div
              role="status"
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 text-xs font-semibold"
            >
              <CheckCircle2 size={15} />
              <span>
                {activeSlot === 'all' ? 'All prescribed medications taken today (+2 bonus!)' : `All ${activeSlot} doses taken`}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              setWindowDraft(doseWindows);
              setWindowError(null);
              setShowWindowConfig((v) => !v);
            }}
            aria-expanded={showWindowConfig}
            className="btn-outline px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
          >
            <Settings size={14} />
            <span>{showWindowConfig ? 'Hide Time Windows' : 'Time Windows'}</span>
          </button>
        </div>
      </div>

      {/* Time Window Lock Error */}
      {windowError && (
        <div
          role="alert"
          className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/35 border border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs flex items-center justify-between gap-3"
        >
          <span className="flex items-center gap-2">
            <Lock size={15} className="shrink-0" />
            {windowError}
          </span>
          <button
            type="button"
            onClick={() => setWindowError(null)}
            className="text-xs font-semibold px-2 py-1 rounded-lg hover:bg-rose-200/40"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Configurable Dose Time Windows Panel */}
      {showWindowConfig && (
        <form
          onSubmit={handleSaveTimeWindows}
          className="card p-5 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--color-line)]">
            <div>
              <h3 className="font-display font-semibold text-base text-[var(--color-ink)]">
                Dose Time Windows Configuration
              </h3>
              <p className="text-xs text-[var(--color-muted)]">
                Each medication section is only interactive inside its configured start–end window and stays locked outside it.
              </p>
            </div>
            <button
              type="button"
              onClick={handleResetTimeWindows}
              className="text-xs font-semibold text-[var(--color-primary)] hover:underline inline-flex items-center gap-1 min-h-[36px]"
            >
              <RotateCcw size={13} /> Reset Defaults
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {(['morning', 'afternoon', 'night'] as DoseSlot[]).map((slot) => {
              const live = slotWindowStatus[slot];
              return (
                <div
                  key={slot}
                  className="p-4 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm capitalize text-[var(--color-ink)]">{slot}</span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        live.open
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-[var(--color-surface)] border border-[var(--color-line)] text-[var(--color-muted)]'
                      }`}
                    >
                      {live.open ? <Unlock size={10} /> : <Lock size={10} />}
                      {live.open ? 'Open' : 'Locked'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)] space-y-1">
                      <span>Start</span>
                      <input
                        type="time"
                        required
                        value={windowDraft[slot].start}
                        onChange={(e) =>
                          setWindowDraft((prev) => ({
                            ...prev,
                            [slot]: { ...prev[slot], start: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs text-[var(--color-ink)]"
                      />
                    </label>
                    <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)] space-y-1">
                      <span>End</span>
                      <input
                        type="time"
                        required
                        value={windowDraft[slot].end}
                        onChange={(e) =>
                          setWindowDraft((prev) => ({
                            ...prev,
                            [slot]: { ...prev[slot], end: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs text-[var(--color-ink)]"
                      />
                    </label>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowWindowConfig(false)}
              className="btn-outline px-4 py-2 rounded-xl text-xs font-semibold min-h-[40px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn-primary px-5 py-2 rounded-xl text-xs font-semibold min-h-[40px]"
            >
              Save Time Windows
            </button>
          </div>
        </form>
      )}

      {/* Dual Reminder System: Pre-dose Alerts & Post-dose Follow-up Prompts */}
      {sectionView === 'schedule' && dualReminders.length > 0 && (
        <div className="card p-4 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--color-primary)]">
            <Bell size={14} /> Active Medication Reminders ({dualReminders.length})
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {dualReminders.slice(0, 4).map((rem) => {
              const med = medications.find((m) => m.id === rem.medicationId);
              const winOpen = slotWindowStatus[rem.slot].open;
              return (
                <div
                  key={rem.id}
                  className="p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] flex flex-col gap-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--color-ink)]">{rem.title}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase shrink-0 ${
                        rem.type === 'pre_dose'
                          ? 'bg-[var(--color-primary-subtle)] text-[var(--color-primary)]'
                          : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      {rem.type === 'pre_dose' ? 'Before Window' : 'Open Now'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--color-muted)]">{rem.message}</p>
                  {med && winOpen && (
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleLogIntake(med, rem.slot, 'taken')}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold"
                      >
                        Taken (+1 pt)
                      </button>
                      <button
                        type="button"
                        onClick={() => handleLogIntake(med, rem.slot, 'missed')}
                        className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-[11px] font-semibold"
                      >
                        Missed
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {sectionView === 'points' ? (
        <div className="space-y-5">
          {/* Points Summary Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { label: 'Total Points', value: pointsHistory.totalLifetimePoints, sub: 'All-time earned' },
              { label: "Today's Points", value: pointsHistory.todayRecord.totalPoints, sub: `Base ${pointsHistory.todayRecord.basePoints} + Bonus ${pointsHistory.todayRecord.bonusPoints}` },
              { label: 'Daily Bonus Rule', value: '+2', sub: 'All scheduled doses taken' },
              { label: 'Confirmed Today', value: `${adherenceStats.taken}/${adherenceStats.total}`, sub: `${pointsHistory.todayRecord.missedCount} missed` },
            ].map((stat) => (
              <div key={stat.label} className="card p-4 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-muted)]">{stat.label}</p>
                <p className="text-2xl font-display font-semibold text-[var(--color-primary)] mt-1 tabular-nums">{stat.value}</p>
                <p className="text-[11px] text-[var(--color-muted)] mt-0.5">{stat.sub}</p>
              </div>
            ))}
          </div>

          {/* Day-wise Breakdown */}
          <div className="space-y-3">
            <h3 className="text-sm font-display font-semibold text-[var(--color-ink)]">
              Day-Wise Points History
            </h3>
            {pointsHistory.days.map((day) => (
              <div key={day.dateKey} className="card p-5 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--color-line)]">
                  <div className="flex items-center gap-2">
                    <Calendar size={15} className="text-[var(--color-primary)]" />
                    <span className="font-semibold text-sm text-[var(--color-ink)]">{day.dateKey}</span>
                    {day.allTaken && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                        All Taken • +2 Bonus
                      </span>
                    )}
                  </div>
                  <div className="text-right text-xs">
                    <span className="font-display text-lg font-semibold text-[var(--color-primary)] tabular-nums">
                      {day.totalPoints} pts
                    </span>
                    <span className="text-[var(--color-muted)] ml-2">
                      (base {day.basePoints} + bonus {day.bonusPoints})
                    </span>
                  </div>
                </div>

                {day.entries.length === 0 ? (
                  <p className="text-xs text-[var(--color-muted)]">No medication intake events logged on this date yet.</p>
                ) : (
                  <div className="space-y-2">
                    {day.entries.map((entry) => (
                      <div
                        key={entry.id}
                        className="p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <p className="font-semibold text-[var(--color-ink)]">
                            {entry.medicationName} <span className="text-[var(--color-muted)] font-normal capitalize">({entry.slot})</span>
                          </p>
                          <p className="text-[11px] text-[var(--color-muted)] mt-0.5">
                            Prescribed: <strong>{entry.prescribedDosage}</strong> •{' '}
                            {new Date(entry.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              entry.status === 'taken'
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                            }`}
                          >
                            {entry.status === 'taken' ? 'Taken' : 'Missed'}
                          </span>
                          <span className="font-mono font-semibold text-[var(--color-primary)]">
                            +{entry.pointsEarned} pt
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : (
      <>
      {/* Action Strip: Time-Locked Tabs & Scanner Button */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        {/* Time-of-Day Filter Tabs */}
        <div className="inline-flex flex-wrap p-1 bg-[var(--color-surface-subtle)] rounded-xl border border-[var(--color-line)] text-xs font-medium gap-1">
          {[
            { id: 'all', label: 'All Doses', open: true },
            { id: 'morning', label: `Morning (${doseWindows.morning.start}–${doseWindows.morning.end})`, open: slotWindowStatus.morning.open },
            { id: 'afternoon', label: `Afternoon (${doseWindows.afternoon.start}–${doseWindows.afternoon.end})`, open: slotWindowStatus.afternoon.open },
            { id: 'night', label: `Night (${doseWindows.night.start}–${doseWindows.night.end})`, open: slotWindowStatus.night.open }
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveSlot(tab.id as any)}
              className={`px-3 py-1.5 rounded-lg transition-all inline-flex items-center gap-1.5 ${activeSlot === tab.id
                ? 'bg-[var(--color-surface)] text-[var(--color-primary)] shadow-sm font-semibold'
                : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                }`}
            >
              {tab.id !== 'all' && (tab.open ? <Unlock size={11} className="text-emerald-600" /> : <Lock size={11} />)}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>

        {/* Prescription Scanner Action Button */}
        <button
          onClick={() => {
            setShowScannerModal(true);
            setCurrentStep('upload');
          }}
          className="btn-accent px-4 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2 shadow-sm min-h-[44px]"
        >
          <Camera size={16} /> Scan / Upload Prescription (JPG, PNG, PDF)
        </button>
      </div>

      {/* Medication Cards Grid */}
      {filteredMeds.length === 0 ? (
        <div className="card p-8 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl text-center space-y-1.5">
          <CheckCircle2 size={28} className="text-[var(--color-primary)] mx-auto" />
          <p className="font-display font-semibold text-base text-[var(--color-ink)]">
            No active medications for this period
          </p>
          <p className="text-xs text-[var(--color-muted)]">
            {closedCourseCount > 0
              ? `${closedCourseCount} completed medication course${closedCourseCount > 1 ? 's have' : ' has'} finished and been automatically closed.`
              : 'Upload a prescription or wait for a doctor-approved protocol.'}
          </p>
        </div>
      ) : (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filteredMeds.map((med) => {
          const cardSlot = resolveCardSlot(med);
          const log = logForMedSlot(med.id, cardSlot);
          const status = log?.status;
          const isAlreadyLogged = Boolean(log);
          const pointsClaimed = status === 'taken';
          const windowEval = slotWindowStatus[cardSlot];
          const daysLeft = getMedicationDaysRemaining(med, clockNow);
          const canInteract = windowEval.open && !isAlreadyLogged;
          return (
            <div
              key={med.id}
              className={`card p-5 bg-[var(--color-surface)] border rounded-2xl transition-all shadow-sm ${
                status === 'taken'
                  ? 'border-emerald-500/40 bg-emerald-50/20 dark:bg-emerald-950/10'
                  : status === 'missed'
                    ? 'border-rose-500/40 bg-rose-50/20 dark:bg-rose-950/10'
                    : !windowEval.open
                      ? 'opacity-75 border-[var(--color-line)]'
                      : 'border-[var(--color-line)]'
              }`}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-display font-semibold text-base text-[var(--color-ink)]">
                      {med.name}
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-[var(--color-surface-subtle)] text-[var(--color-muted)] border border-[var(--color-line)] uppercase font-semibold">
                      {med.dosage}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        windowEval.open
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-[var(--color-surface-subtle)] text-[var(--color-muted)] border border-[var(--color-line)]'
                      }`}
                    >
                      {windowEval.open ? <Unlock size={10} /> : <Lock size={10} />}
                      {windowEval.statusMessage}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--color-muted)]">
                    {med.frequency} • {(med.timing || 'scheduled').replace(/_/g, ' ')} • <span className="capitalize">{cardSlot}</span>
                  </p>
                  <p className="text-xs text-[var(--color-ink)]/80 pt-1">
                    {med.instructions}
                  </p>
                </div>

                <div className="text-right shrink-0 space-y-1">
                  <span className="text-[11px] font-mono text-[var(--color-primary)] font-semibold flex items-center gap-1 justify-end">
                    <Clock size={12} /> {windowEval.label}
                  </span>
                  <span className="text-[10px] text-[var(--color-muted)] block">
                    {daysLeft === null
                      ? `${med.durationDays} Days Course`
                      : daysLeft === 1
                        ? 'Last day of course'
                        : `${daysLeft} days left`}
                  </span>
                  {/* Compact inline Coin + Checkbox indicator */}
                  <div
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold ${
                      pointsClaimed
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                        : status === 'missed'
                          ? 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
                          : 'bg-[var(--color-surface-subtle)] border-[var(--color-line)] text-[var(--color-ink)]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`w-3.5 h-3.5 rounded-[4px] border flex items-center justify-center ${
                        pointsClaimed
                          ? 'bg-emerald-600 border-emerald-600 text-white'
                          : 'border-[var(--color-muted)]/60 bg-[var(--color-surface)]'
                      }`}
                    >
                      {pointsClaimed && <Check size={10} strokeWidth={3} />}
                    </span>
                    <Coins size={12} className="text-amber-500 shrink-0" aria-hidden="true" />
                    <span className="tabular-nums">
                      {pointsClaimed ? '+1 pt claimed' : status === 'missed' ? '0 pt' : '+1 pt'}
                    </span>
                  </div>
                </div>
              </div>

              {log && (
                <div className="mt-3 px-3 py-2 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-[11px] flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[var(--color-muted)]">
                    Logged <strong className="text-[var(--color-ink)]">{log.status === 'taken' ? 'Taken' : 'Missed'}</strong> at{' '}
                    {new Date(log.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                  <span className="font-semibold text-[var(--color-primary)]">
                    {log.status === 'taken' ? 'Done • Claimed once' : 'Recorded'}
                  </span>
                </div>
              )}

              {/* Time-Bound & Single-Claim Action Buttons */}
              <div className="grid grid-cols-2 gap-2 mt-4 pt-3 border-t border-[var(--color-line)] text-xs">
                <button
                  type="button"
                  disabled={!canInteract}
                  onClick={() => handleLogIntake(med, cardSlot, 'taken')}
                  className={`py-2 px-3 rounded-xl font-semibold flex items-center justify-center gap-1.5 transition-all min-h-[44px] disabled:opacity-55 disabled:cursor-not-allowed ${status === 'taken'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'border border-[var(--color-line)] hover:bg-[var(--color-surface-subtle)] text-[var(--color-ink)]'
                    }`}
                >
                  {pointsClaimed ? <CheckCircle2 size={15} /> : !windowEval.open ? <Lock size={14} /> : <Coins size={14} className="text-amber-500" />}
                  <span>{pointsClaimed ? 'Done (+1 pt)' : 'Taken (+1 pt)'}</span>
                </button>
                <button
                  type="button"
                  disabled={!canInteract}
                  onClick={() => handleLogIntake(med, cardSlot, 'missed')}
                  className={`py-2 px-3 rounded-xl font-semibold flex items-center justify-center gap-1.5 transition-all min-h-[44px] disabled:opacity-55 disabled:cursor-not-allowed ${status === 'missed'
                    ? 'bg-rose-600 text-white shadow-sm'
                    : 'border border-[var(--color-line)] hover:bg-[var(--color-surface-subtle)] text-[var(--color-ink)]'
                    }`}
                >
                  {!windowEval.open && !isAlreadyLogged ? <Lock size={14} /> : <XCircle size={15} />}
                  <span>Missed</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>
      )}
      </>
      )}

      {/* REAL OCR PRESCRIPTION MODAL */}
      {showScannerModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-[var(--color-surface)] text-[var(--color-ink)] w-full max-w-2xl rounded-3xl p-6 sm:p-8 shadow-2xl border border-[var(--color-line)] animate-scaleIn space-y-5 max-h-[90vh] flex flex-col overflow-hidden">

            {/* Modal Header */}
            <div className="flex items-center justify-between pb-3 border-b border-[var(--color-line)] shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-[var(--color-mist)] text-[var(--color-primary)] flex items-center justify-center border border-[var(--color-line)]">
                  <Camera size={20} />
                </div>
                <div>
                  <h3 className="font-display font-semibold text-lg">Real Prescription OCR & Analysis</h3>
                  <p className="text-xs text-[var(--color-muted)]">
                    {currentStep === 'upload'
                      ? 'Upload doctor prescription file (JPG, JPEG, PNG, or PDF)'
                      : 'Mandatory Review: Verify extracted details before approving'}
                  </p>
                </div>
              </div>
              <button
                onClick={handleCloseModal}
                className="p-2 text-[var(--color-muted)] hover:text-[var(--color-ink)] rounded-lg min-h-[44px] min-w-[44px] flex items-center justify-center"
                aria-label="Close modal"
              >
                ✕
              </button>
            </div>

            {/* STEP 1: FILE UPLOAD SCREEN */}
            {currentStep === 'upload' && (
              <div className="space-y-4 overflow-y-auto pr-1 flex-1 min-h-0">
                <div
                  onDrop={handleDrop}
                  onDragOver={handleDragOver}
                  onClick={() => fileInputRef.current?.click()}
                  className="border-2 border-dashed border-[var(--color-line)] hover:border-[var(--color-primary)] bg-[var(--color-surface-subtle)] rounded-2xl p-6 sm:p-8 text-center cursor-pointer transition-all space-y-3"
                >
                  <input
                    type="file"
                    ref={fileInputRef}
                    onChange={handleFileSelect}
                    accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
                    className="hidden"
                  />
                  <div className="w-14 h-14 rounded-2xl bg-[var(--color-mist)] text-[var(--color-primary)] flex items-center justify-center mx-auto shadow-inner">
                    <FileUp size={28} />
                  </div>
                  <div>
                    <p className="font-semibold text-sm text-[var(--color-ink)]">
                      Click to choose prescription file or drag & drop
                    </p>
                    <p className="text-xs text-[var(--color-muted)] mt-1">
                      Supports JPG, JPEG, PNG medical photos and official PDF prescription documents
                    </p>
                  </div>
                  <span className="inline-block px-3 py-1 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-full text-[10px] font-semibold text-[var(--color-primary)]">
                    Max file size: 15 MB • Client-Side Secure OCR
                  </span>
                </div>

                {/* Selected File Card */}
                {selectedFile && (
                  <div className="p-4 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      {filePreviewUrl ? (
                        <img
                          src={filePreviewUrl}
                          alt="Prescription preview"
                          className="w-12 h-12 object-cover rounded-xl border border-[var(--color-line)]"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-xl bg-red-100 dark:bg-red-950/40 text-red-600 flex items-center justify-center font-bold text-xs border border-red-200">
                          PDF
                        </div>
                      )}
                      <div>
                        <p className="font-semibold text-xs text-[var(--color-ink)] truncate max-w-xs">
                          {selectedFile.name}
                        </p>
                        <p className="text-[10px] text-[var(--color-muted)]">
                          {(selectedFile.size / 1024).toFixed(1)} KB • {selectedFile.type || 'Document'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedFile(null);
                        setFilePreviewUrl(null);
                      }}
                      className="text-xs text-rose-600 hover:text-rose-700 font-semibold p-2"
                    >
                      Remove
                    </button>
                  </div>
                )}

                {/* Progress / Scanning State */}
                {scanning && (
                  <div className="p-4 bg-[var(--color-surface-subtle)] border border-[var(--color-line)] rounded-2xl space-y-2 animate-fadeIn">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="text-[var(--color-primary)]">{scanStage}</span>
                      <span className="font-mono">{scanProgress}%</span>
                    </div>
                    <div className="w-full bg-[var(--color-line)] h-2 rounded-full overflow-hidden">
                      <div
                        className="bg-[var(--color-primary)] h-full transition-all duration-300"
                        style={{ width: `${scanProgress}%` }}
                      />
                    </div>
                  </div>
                )}

                <div className="p-3 bg-[var(--color-surface-subtle)] border border-[var(--color-line)] rounded-xl text-[11px] text-[var(--color-muted)] flex items-start gap-2">
                  <Shield size={14} className="text-[var(--color-primary)] shrink-0 mt-0.5" />
                  <span>
                    HIPAA Compliance Guarantee: Prescription image data is processed privately in your browser session. Raw images are never permanently logged or shared without clinical authorization.
                  </span>
                </div>

                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={handleCloseModal}
                    className="btn-outline flex-1 py-3 text-xs rounded-xl min-h-[44px]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={scanning || !selectedFile}
                    onClick={handleRunOcrExtraction}
                    className="btn-primary flex-[2] py-3 text-xs rounded-xl flex items-center justify-center gap-2 disabled:opacity-50 min-h-[44px]"
                  >
                    {scanning ? (
                      <MedicareWaveLoader variant="button" text="Extracting Clinical Data..." />
                    ) : (
                      <>
                        <Camera size={14} />
                        <span>Run Real OCR Extraction</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            {/* STEP 2: MANDATORY REVIEW & APPROVAL SCREEN */}
            {currentStep === 'review' && (
              <div className="space-y-4 overflow-y-auto pr-1 flex-1 min-h-0">
                {/* Mandatory Approval Warning Banner */}
                <div className="p-3.5 bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/60 rounded-xl text-amber-900 dark:text-amber-200 text-xs flex items-start gap-2.5">
                  <AlertCircle size={16} className="text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <strong>Mandatory Patient Approval Required:</strong>
                    <p className="mt-0.5 text-amber-800/90 dark:text-amber-300/90">
                      The items below were extracted from your uploaded prescription. Please carefully verify and correct any medicine names, dosages, or instructions.
                      <strong> No medications will be saved to your schedule until you click "Approve & Add to Daily Schedule" below.</strong>
                    </p>
                  </div>
                </div>

                {/* Interaction Notice in Review */}
                {reviewInteractions.length > 0 && (
                  <div className="p-3 bg-rose-50 dark:bg-rose-950/30 border border-rose-300 dark:border-rose-800 rounded-xl text-rose-900 dark:text-rose-200 text-xs space-y-1">
                    <div className="flex items-center gap-2 font-semibold">
                      <AlertTriangle size={14} className="text-rose-600" />
                      <span>Drug Interaction Warning ({reviewInteractions.length} detected)</span>
                    </div>
                    {reviewInteractions.map((int, i) => (
                      <p key={i} className="text-[11px] text-rose-800 dark:text-rose-300">
                        • {int.drugs[0].toUpperCase()} + {int.drugs[1].toUpperCase()}: {int.description}
                      </p>
                    ))}
                  </div>
                )}

                {/* OCR Provider / Empty-Detection Warning */}
                {ocrResult?.warning && (
                  <div
                    role="alert"
                    className="p-3.5 bg-rose-50 dark:bg-rose-950/35 border border-rose-300 dark:border-rose-800 rounded-xl text-rose-800 dark:text-rose-200 text-xs flex items-start gap-2.5"
                  >
                    <AlertTriangle size={16} className="text-rose-600 shrink-0 mt-0.5" />
                    <div>
                      <strong>OCR Extraction Notice:</strong>
                      <p className="mt-0.5">{ocrResult.warning}</p>
                    </div>
                  </div>
                )}

                {/* Editable Items List */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                      Extracted Medications ({reviewItems.length})
                    </span>
                    <button
                      type="button"
                      onClick={handleAddBlankItem}
                      className="text-xs text-[var(--color-primary)] font-semibold flex items-center gap-1 hover:underline"
                    >
                      <Plus size={13} /> Add Medicine
                    </button>
                  </div>

                  {reviewItems.map((item, idx) => (
                    <div
                      key={item.id || idx}
                      className="p-4 bg-[var(--color-surface-subtle)] border border-[var(--color-line)] rounded-2xl space-y-3 text-xs"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-mono text-[10px] font-bold px-2 py-0.5 rounded bg-[var(--color-surface)] border border-[var(--color-line)] text-[var(--color-primary)]">
                          #{idx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveItem(idx)}
                          className="text-[var(--color-muted)] hover:text-rose-600 p-1"
                          title="Delete medication"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="text-[10px] font-semibold uppercase text-[var(--color-muted)] block mb-1">
                            Medicine Name
                          </label>
                          <input
                            type="text"
                            value={item.name}
                            onChange={(e) => handleUpdateItem(idx, 'name', e.target.value)}
                            placeholder="e.g. Atorvastatin"
                            className="w-full p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs text-[var(--color-ink)] focus:outline-none focus:border-[var(--color-primary)] font-semibold"
                          />
                        </div>

                        <div>
                          <label className="text-[10px] font-semibold uppercase text-[var(--color-muted)] block mb-1">
                            Dosage / Strength
                          </label>
                          <input
                            type="text"
                            value={item.dosage}
                            onChange={(e) => handleUpdateItem(idx, 'dosage', e.target.value)}
                            placeholder="e.g. 20 mg, 500 mg"
                            className="w-full p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs text-[var(--color-ink)] focus:outline-none focus:border-[var(--color-primary)]"
                          />
                        </div>

                        <div>
                          <label className="text-[10px] font-semibold uppercase text-[var(--color-muted)] block mb-1">
                            Frequency & Timing
                          </label>
                          <select
                            value={item.frequency}
                            onChange={(e) => handleUpdateItem(idx, 'frequency', e.target.value)}
                            className="w-full p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs text-[var(--color-ink)] focus:outline-none focus:border-[var(--color-primary)]"
                          >
                            <option value="Once daily (Morning 1-0-0)">Once daily (Morning 1-0-0)</option>
                            <option value="Twice daily (1-0-1)">Twice daily (1-0-1)</option>
                            <option value="Three times daily (1-1-1)">Three times daily (1-1-1)</option>
                            <option value="Once daily (Night 0-0-1)">Once daily (Night 0-0-1)</option>
                            <option value="As needed (SOS / PRN)">As needed (SOS / PRN)</option>
                            <option value="Once weekly">Once weekly</option>
                          </select>
                        </div>

                        <div>
                          <label className="text-[10px] font-semibold uppercase text-[var(--color-muted)] block mb-1">
                            Duration (Days)
                          </label>
                          <input
                            type="number"
                            min="1"
                            max="365"
                            value={item.durationDays}
                            onChange={(e) => handleUpdateItem(idx, 'durationDays', parseInt(e.target.value, 10) || 1)}
                            className="w-full p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs text-[var(--color-ink)] focus:outline-none focus:border-[var(--color-primary)] font-mono"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="text-[10px] font-semibold uppercase text-[var(--color-muted)] block mb-1">
                          Doctor's Instructions
                        </label>
                        <input
                          type="text"
                          value={item.instructions}
                          onChange={(e) => handleUpdateItem(idx, 'instructions', e.target.value)}
                          placeholder="e.g. Take after food with water"
                          className="w-full p-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs text-[var(--color-ink)] focus:outline-none focus:border-[var(--color-primary)]"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {/* Action Buttons for Mandatory Approval */}
                <div className="flex flex-col sm:flex-row gap-3 pt-3 border-t border-[var(--color-line)] shrink-0">
                  <button
                    type="button"
                    onClick={handleCloseModal}
                    className="btn-outline flex-1 py-3 text-xs rounded-xl min-h-[44px]"
                  >
                    Discard & Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleApprovePrescription}
                    className="btn-primary flex-[2] py-3 text-xs font-semibold rounded-xl flex items-center justify-center gap-2 shadow-sm min-h-[44px]"
                  >
                    <CheckCircle2 size={16} />
                    <span>Approve & Add to Daily Schedule</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Pharmacy Partner Order Modal */}
      {showPharmacyModal && (
        <PharmacyOrderModal
          isOpen={showPharmacyModal}
          onClose={() => setShowPharmacyModal(false)}
          prescriptionItems={medications.map(m => ({ name: m.name, dosage: m.dosage }))}
        />
      )}
    </div>
  );
}
