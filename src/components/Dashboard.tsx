import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { db } from '../lib/firebase';
import { collection, query, where, getDocs, doc, getDoc, updateDoc, addDoc, limit } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import {
  Calendar, Clock, User, Trash2, Plus, MessageCircle, Activity, ChevronRight,
  FileText, Receipt, ClipboardList, Pill, TestTube2, Video, TrendingUp,
  Shield, Bed, Smartphone, Phone, AlertCircle, CheckCircle2,
  MoreVertical, X, Download, Share2, Bell, Sparkles, Droplets, ShieldCheck,
  Navigation, Compass, MapPin, Search, Coins
} from 'lucide-react';
import { Chat } from './Chat';
import { AIPreConsultationModal } from './AIPreConsultationModal';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import { ConsentManagementModal } from './clinical/ConsentManagementModal';
import { FamilyManagementModal } from './clinical/FamilyManagementModal';
import { WearableSyncModal } from './clinical/WearableSyncModal';
import { PharmacyOrderModal } from './clinical/PharmacyOrderModal';
import { EmergencySOSModal } from './location/EmergencySOSModal';
import { AppointmentNavigationModal } from './location/AppointmentNavigationModal';
import { PatientLocationPreferencesModal } from './location/PatientLocationPreferencesModal';
import { vitalsDeviceService, hydrateVitalsFromFirestore } from '../services/clinical/vitalsDeviceService';
import { masterAdminService, SpecialityCount } from '../services/admin/masterAdminService';
import { normalizeAppointmentStatus, transitionAppointmentStatus } from '../services/clinical/appointmentService';
import { Pagination } from './common/Pagination';
import { paginateItems } from './common/paginationUtils';
import { PatientIdBadge } from './common/PatientIdBadge';
import { getOrAssignPersistentPatientId } from '../services/clinical/patientIdService';
import {
  countScheduledDoses,
  getApprovedPrescriptionsForPatient,
  getDailyPointsHistory,
  isMedicationActive,
  subscribeMedicationSync,
} from '../services/clinical/medicationRewardsService';
import type { ParsedMedication } from '../services/ai/prescriptionParser';

interface Appointment {
  id: string;
  appointment_date: string;
  appointment_time: string;
  status: string;
  notes: string | null;
  type?: string;
  doctor: {
    name: string;
    specialization: string | null;
  };
}

interface DashboardProps {
  onBookNew: () => void;
}

export function Dashboard({ onBookNew }: DashboardProps) {
  const { user } = useAuth();
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [appointmentsError, setAppointmentsError] = useState<string | null>(null);
  const [patientName, setPatientName] = useState(() => {
    return user?.displayName || (user?.email ? user.email.split('@')[0] : '');
  });
  const [persistentPatientId, setPersistentPatientId] = useState<string>('');
  const [selectedAppointment, setSelectedAppointment] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [doctorName, setDoctorName] = useState('');
  const [aiAnalysis, setAiAnalysis] = useState<string | null>(null);
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [showSummaryPreview, setShowSummaryPreview] = useState(false);
  const [viewingAppointment, setViewingAppointment] = useState<Appointment | null>(null);
  const [medicalReports, setMedicalReports] = useState<any[]>([]);
  const [patientVitals, setPatientVitals] = useState<any>(null);
  const [activeTab, setActiveTab] = useState<'all' | 'upcoming' | 'telemedicine'>('all');
  const [appointmentSearch, setAppointmentSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(5);
  const appointmentsSectionRef = useRef<HTMLDivElement>(null);
  const [showConsentModal, setShowConsentModal] = useState(false);
  const [showFamilyModal, setShowFamilyModal] = useState(false);
  const [showWearableModal, setShowWearableModal] = useState(false);
  const [showPharmacyOrderModal, setShowPharmacyOrderModal] = useState(false);
  const [extendedVitals, setExtendedVitals] = useState<any>(null);

  const [specialityCounts, setSpecialityCounts] = useState<SpecialityCount[]>(() =>
    masterAdminService.getSpecialityCounts()
  );

  useEffect(() => {
    const syncMaster = () => {
      setSpecialityCounts(masterAdminService.getSpecialityCounts());
    };
    syncMaster();
    return masterAdminService.subscribe(syncMaster);
  }, []);

  const loadPatientVitals = useCallback(async () => {
    if (!user) {
      setPatientVitals(null);
      setExtendedVitals(null);
      return;
    }
    try {
      const vitalsDoc = await getDoc(doc(db, 'patient_vitals', user.uid));
      setPatientVitals(vitalsDoc.exists() ? vitalsDoc.data() : null);
      const history = await hydrateVitalsFromFirestore(user.uid);
      setExtendedVitals(history.length > 0 ? history[0] : null);
    } catch (error) {
      console.error('Error loading patient vitals:', error);
      const localHistory = vitalsDeviceService.getVitalsHistory(user.uid);
      setExtendedVitals(localHistory.length > 0 ? localHistory[0] : null);
    }
  }, [user]);

  const loadMedicalReports = useCallback(async () => {
    if (!user) return;
    try {
      let reports: any[] = [];
      try {
        const q = query(
          collection(db, 'medical_reports'),
          where('patient_id', '==', user.uid),
          limit(5)
        );
        const querySnapshot = await getDocs(q);
        reports = querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      } catch (err) {
        console.warn('Firestore medical_reports query fallback:', err);
      }

      // Merge with persistent local cache
      try {
        const stored = localStorage.getItem('olmera_reports_cache');
        if (stored) {
          const cached = JSON.parse(stored);
          cached.forEach((c: any) => {
            if (c.patient_id === user.uid && !reports.some(r => r.id === c.id)) {
              reports.unshift(c);
            }
          });
        }
      } catch (e) {
        console.warn('Local reports cache parse error:', e);
      }

      // Sort newest first
      reports.sort((a, b) => new Date(b.uploaded_at || 0).getTime() - new Date(a.uploaded_at || 0).getTime());
      setMedicalReports(reports.slice(0, 3));
    } catch (error) {
      console.error('Error loading medical reports:', error);
    }
  }, [user]);

  const [showEmergencyModal, setShowEmergencyModal] = useState(false);
  const [medicationSyncTick, setMedicationSyncTick] = useState(0);

  useEffect(() => {
    return subscribeMedicationSync(() => setMedicationSyncTick((t) => t + 1));
  }, []);

  const dashboardMedicationStatus = useMemo(() => {
    void medicationSyncTick;
    const pid = user?.uid || 'guest';
    const approved = getApprovedPrescriptionsForPatient(user?.uid)
      .flatMap((r) => r.medications)
      .filter((m) => isMedicationActive(m));
    const meds: ParsedMedication[] = approved;
    const scheduled = countScheduledDoses(meds, 'all');
    const history = getDailyPointsHistory(pid, scheduled);
    return { meds, today: history.todayRecord, totalPoints: history.totalLifetimePoints };
  }, [user?.uid, medicationSyncTick]);
  const [showAIModal, setShowAIModal] = useState(false);
  const [emergencyStep, setEmergencyStep] = useState<'initial' | 'ambulance' | 'booking'>('initial');
  const [reschedulingApt, setReschedulingApt] = useState<string | null>(null);
  const [showRescheduleModal, setShowRescheduleModal] = useState(false);
  const [showIntakeModal, setShowIntakeModal] = useState(false);
  const [intakeAppointment, setIntakeAppointment] = useState<Appointment | null>(null);
  const [navigatingAppointment, setNavigatingAppointment] = useState<Appointment | null>(null);
  const [showLocationPrefsModal, setShowLocationPrefsModal] = useState(false);

  const loadPatientProfile = useCallback(async () => {
    if (!user) return;

    // Dynamically resolve name directly from authenticated credentials
    const emailPrefix = user.email ? user.email.split('@')[0].replace(/[._-]/g, ' ') : '';
    const cleanAuthName = (user.displayName && user.displayName !== 'Demo Patient' && user.displayName !== 'Patient') 
      ? user.displayName 
      : emailPrefix;

    if (cleanAuthName) {
      setPatientName(cleanAuthName);
    }

    try {
      // 1. By UID from genuine authenticated patient profile
      if (user.uid && !user.uid.startsWith('demo-')) {
        const patientDoc = await getDoc(doc(db, 'patients', user.uid));
        if (patientDoc.exists()) {
          const docData = patientDoc.data();
          if (docData.full_name && (!user.email || !docData.email || docData.email === user.email)) {
            setPatientName(docData.full_name);
            return;
          }
        }
      }

      // 2. Query patients by authenticated email
      if (user.email) {
        const byEmail = await getDocs(query(
          collection(db, 'patients'),
          where('email', '==', user.email),
          limit(1)
        ));
        if (!byEmail.empty && byEmail.docs[0].data().full_name) {
          setPatientName(byEmail.docs[0].data().full_name);
          return;
        }
      }

      // 3. Fallback to clean auth credential name
      if (cleanAuthName) {
        setPatientName(cleanAuthName);
      }
    } catch (error) {
      console.error('Error loading patient profile:', error);
      if (cleanAuthName) setPatientName(cleanAuthName);
    }
  }, [user]);

  const loadAppointments = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setAppointmentsError(null);

    try {
      // Query the owner's consultations using only an equality filter so the
      // request relies on the automatic single-field index. Ordering is applied
      // client-side (below): combining a `where` with `orderBy` on other fields
      // requires a composite index this project does not provision, which
      // previously made the whole queue silently fail to render.
      const q = query(
        collection(db, 'appointments'),
        where('patient_id', '==', user.uid)
      );

      const querySnapshot = await getDocs(q);
      const appointmentsData: Appointment[] = [];

      for (const appointmentDoc of querySnapshot.docs) {
        const aptData = appointmentDoc.data();

        let doctorData: { name: string; specialization: string } = {
          name:
            (typeof aptData.doctor_name === 'string' && aptData.doctor_name.trim()) ||
            'Specialist Physician',
          specialization:
            (typeof aptData.specialization === 'string' && aptData.specialization.trim()) ||
            'General Medicine',
        };
        if (aptData.doctor_id) {
          try {
            const doctorDoc = await getDoc(doc(db, 'doctors', aptData.doctor_id));
            if (doctorDoc.exists()) {
              const rawDoc = doctorDoc.data() as Record<string, unknown>;
              const resolvedName = [
                rawDoc.name,
                rawDoc.fullName,
                rawDoc.full_name,
                rawDoc.displayName,
                aptData.doctor_name,
              ].find((v): v is string => typeof v === 'string' && v.trim().length > 0);
              const resolvedSpec = [
                rawDoc.specialization,
                rawDoc.specialty,
                aptData.specialization,
              ].find((v): v is string => typeof v === 'string' && v.trim().length > 0);
              doctorData = {
                name: resolvedName ? resolvedName.trim() : doctorData.name,
                specialization: resolvedSpec ? resolvedSpec.trim() : doctorData.specialization,
              };
            }
          } catch (e) {
            console.warn('Could not fetch doctor doc', e);
          }
        }

        appointmentsData.push({
          id: appointmentDoc.id,
          appointment_date: aptData.appointment_date || '',
          appointment_time: aptData.appointment_time || '',
          status: normalizeAppointmentStatus(aptData.status),
          notes: aptData.notes ?? null,
          type: aptData.type || 'In-person',
          doctor: {
            name: doctorData.name,
            specialization: doctorData.specialization
          }
        });
      }

      // Chronological order (date, then time) — mirrors the previous server-side orderBy.
      appointmentsData.sort((a, b) =>
        `${a.appointment_date}T${a.appointment_time}`.localeCompare(`${b.appointment_date}T${b.appointment_time}`)
      );

      setAppointments(appointmentsData);
    } catch (error) {
      console.error('Error loading appointments:', error);
      setAppointmentsError('We could not load your consultations right now. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!user?.email) return;
    let cancelled = false;
    getOrAssignPersistentPatientId({
      uid: user.uid,
      email: user.email,
      fullName: patientName || user.displayName || user.email.split('@')[0],
    })
      .then((rec) => {
        if (!cancelled) setPersistentPatientId(rec.patientId);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user?.uid, user?.email, user?.displayName, patientName]);

  useEffect(() => {
    loadAppointments();
    loadPatientProfile();
    loadMedicalReports();
    loadPatientVitals();
  }, [loadAppointments, loadPatientProfile, loadMedicalReports, loadPatientVitals]);

  const cancelAppointment = async (appointmentId: string) => {
    if (!confirm('Are you sure you want to cancel this appointment?')) return;

    try {
      const res = await transitionAppointmentStatus(
        appointmentId,
        'cancelled',
        'patient',
        user?.uid || 'unknown'
      );
      if (!res.success) {
        alert(res.error || 'Failed to cancel appointment');
        return;
      }

      setAppointments(appointments.map(apt => apt.id === appointmentId ? { ...apt, status: 'cancelled' } : apt));
    } catch (error) {
      console.error('Error canceling appointment:', error);
      alert('Failed to cancel appointment');
    }
  };

  const handleReschedule = async (appointmentId: string, newDate: string, newTime: string) => {
    try {
      const appointmentRef = doc(db, 'appointments', appointmentId);
      await updateDoc(appointmentRef, {
        appointment_date: newDate,
        appointment_time: newTime,
        status: 'rescheduled'
      });
      setShowRescheduleModal(false);
      loadAppointments();
    } catch (error) {
      console.error('Error rescheduling:', error);
    }
  };

  const requestEmergencyAmbulance = async (location: string) => {
    try {
      await addDoc(collection(db, 'emergency_requests'), {
        patient_id: user?.uid,
        type: 'ambulance',
        status: 'dispatched',
        location: location,
        timestamp: new Date().toISOString()
      });
      alert('Emergency Ambulance dispatched to ' + location + '. A coordinator has been notified.');
      setShowEmergencyModal(false);
      setEmergencyStep('initial');
    } catch (error) {
      console.error('Emergency request failed:', error);
    }
  };

  const bookEmergencyConsultation = async (symptoms: string) => {
    try {
      const q = query(collection(db, 'doctors'), where('specialization', '==', 'Emergency Medicine'));
      const snapshot = await getDocs(q);
      const doctor = snapshot.docs[0];

      await addDoc(collection(db, 'appointments'), {
        patient_id: user?.uid,
        doctor_id: doctor?.id || 'emergency_default',
        appointment_date: new Date().toISOString().split('T')[0],
        appointment_time: new Date().toLocaleTimeString('en-US', { hour12: false }).slice(0, 5),
        status: 'emergency',
        notes: symptoms,
        type: 'emergency_quick_book'
      });

      alert('Emergency consultation scheduled. An on-call physician is reviewing your request.');
      setShowEmergencyModal(false);
      setEmergencyStep('initial');
      loadAppointments();
    } catch (error) {
      console.error('Emergency booking failed:', error);
    }
  };

  const runAIAnalysis = async (symptoms: string) => {
    if (!symptoms.trim()) return;
    setAnalyzing(true);
    setAiAnalysis(null);
    try {
      const lower = symptoms.toLowerCase();
      const redFlag = /(chest pain|shortness of breath|difficulty breathing|unconscious|stroke|slurred speech|severe bleeding|heart attack)/.test(lower);
      setAiAnalysis(
        redFlag
          ? `Urgent Notice: Symptoms you described may require immediate emergency medical attention. Please dial 108 now or visit the nearest emergency department. Do not wait for an online triage response.`
          : `Automated clinical triage is not active for this session, so we do not generate unverified diagnosis levels. To have a licensed physician review these symptoms, book a consultation or message Olmera Care Concierge.`
      );
    } catch (error) {
      console.error('AI Analysis failed:', error);
    } finally {
      setAnalyzing(false);
    }
  };

  const generateAISummary = async () => {
    setAnalyzing(true);
    try {
      setAiSummary(`Olmera Patient Snapshot

Patient: ${patientName || user?.displayName || user?.email?.split('@')[0] || 'Patient'}
Patient ID: ${persistentPatientId || 'ID pending'}
Date: ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
Recorded Appointments: ${appointments.length}
Uploaded Reports: ${medicalReports.length}
Active Medications: ${dashboardMedicationStatus.meds.length}`);
      setShowSummaryPreview(true);
    } catch (error) {
      console.error('Failed to generate AI summary:', error);
    } finally {
      setAnalyzing(false);
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'confirmed':
      case 'checked_in':
        return 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900/40';
      case 'scheduled':
      case 'pending':
        return 'bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300 border border-amber-200 dark:border-amber-900/40';
      case 'in_progress':
        return 'bg-[var(--color-primary)]/15 text-[var(--color-primary)] border border-[var(--color-primary)]/30';
      case 'completed':
        return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800';
      case 'emergency':
        return 'bg-rose-50 text-rose-800 dark:bg-rose-950/30 dark:text-rose-300 border border-rose-200 dark:border-rose-900/40';
      case 'cancelled':
        return 'bg-[var(--color-surface-subtle)] text-[var(--color-muted)] border border-[var(--color-line)]';
      default:
        return 'bg-[var(--color-surface-subtle)] text-[var(--color-primary)] border border-[var(--color-line)]';
    }
  };

  const appointmentCounts = useMemo(() => {
    const now = new Date();
    let upcoming = 0;
    let video = 0;
    for (const apt of appointments) {
      const aptDate = new Date(`${apt.appointment_date}T${apt.appointment_time}`);
      if (aptDate >= now && apt.status !== 'cancelled') upcoming++;
      if (apt.type === 'Tele-consultation' || apt.type === 'telemedicine') video++;
    }
    return { all: appointments.length, upcoming, video };
  }, [appointments]);

  const filteredAppointments = useMemo(() => {
    const now = new Date();
    const q = appointmentSearch.trim().toLowerCase();
    return appointments.filter((apt) => {
      if (activeTab === 'upcoming') {
        const aptDate = new Date(`${apt.appointment_date}T${apt.appointment_time}`);
        if (!(aptDate >= now && apt.status !== 'cancelled')) return false;
      } else if (activeTab === 'telemedicine') {
        if (!(apt.type === 'Tele-consultation' || apt.type === 'telemedicine')) return false;
      }
      if (!q) return true;
      return (
        (apt.doctor.name || '').toLowerCase().includes(q) ||
        (apt.doctor.specialization || '').toLowerCase().includes(q) ||
        (apt.status || '').toLowerCase().replace('_', ' ').includes(q) ||
        (apt.type || '').toLowerCase().includes(q) ||
        (apt.appointment_date || '').includes(q)
      );
    });
  }, [appointments, activeTab, appointmentSearch]);

  const paginatedAppointments = useMemo(
    () => paginateItems(filteredAppointments, currentPage, itemsPerPage),
    [filteredAppointments, currentPage, itemsPerPage]
  );

  // Clamp currentPage if records shrink (e.g., after cancellation)
  useEffect(() => {
    if (currentPage > paginatedAppointments.totalPages) {
      setCurrentPage(paginatedAppointments.totalPages);
    }
  }, [currentPage, paginatedAppointments.totalPages]);

  const handleTabChange = (nextTab: 'all' | 'upcoming' | 'telemedicine') => {
    setActiveTab(nextTab);
    setCurrentPage(1);
  };

  const handleSearchChange = (value: string) => {
    setAppointmentSearch(value);
    setCurrentPage(1);
  };

  const handlePageSizeChange = (size: number) => {
    setItemsPerPage(size);
    setCurrentPage(1);
  };

  const handlePageChange = (page: number) => {
    setCurrentPage(page);
    if (appointmentsSectionRef.current) {
      const rect = appointmentsSectionRef.current.getBoundingClientRect();
      if (rect.top < 0) {
        const prefersReduced =
          typeof window !== 'undefined' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        appointmentsSectionRef.current.scrollIntoView({
          behavior: prefersReduced ? 'auto' : 'smooth',
          block: 'start',
        });
      }
    }
  };

  return (
    <div className="space-y-6 lg:space-y-8 animate-fadeIn pb-12 relative w-full font-ui">
      
      {/* Hero: Patient Command Center Header */}
      <section className="relative overflow-hidden bg-[var(--color-primary)] text-white rounded-3xl p-6 sm:p-8 lg:p-10 border border-[var(--color-line)] shadow-sm">
        <div className="relative z-10 flex flex-col xl:flex-row items-start xl:items-center justify-between gap-8">
          <div className="max-w-3xl space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white/10 rounded-full text-xs font-medium uppercase tracking-wider text-[var(--color-mist)] border border-white/15">
                <ShieldCheck size={14} className="text-[var(--color-mist)]" />
                Patient Portal
              </span>
              <PatientIdBadge
                compact
                label="Patient ID"
                patientId={persistentPatientId || 'ID pending'}
              />
            </div>

            <div>
              <h1 className="text-2xl sm:text-3xl lg:text-4xl font-display font-semibold tracking-tight leading-tight text-white">
                Welcome back, <span className="capitalize text-[var(--color-mist)]">{patientName || user?.displayName || user?.email?.split('@')[0] || 'Patient'}</span>
              </h1>
              <p className="text-[var(--color-mist)] text-sm sm:text-base font-normal mt-1.5 max-w-2xl leading-relaxed">
                Manage your consultations, lab reports, prescriptions, and recorded vitals in one quiet place.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              {/* Single Signal Coral element on screen for primary CTA */}
              <button
                type="button"
                onClick={onBookNew}
                className="btn-accent min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-sm transition-all flex items-center gap-2 shadow-sm"
              >
                <Plus size={18} /> Book Consultation
              </button>
              <button
                type="button"
                onClick={() => (window as any).setView('telemedicine')}
                className="min-h-[44px] px-5 py-2.5 bg-white/10 hover:bg-white/20 border border-white/20 text-white rounded-xl font-medium text-sm transition-all flex items-center gap-2"
              >
                <Video size={18} /> Teleconsultation
              </button>
              <button
                type="button"
                onClick={() => (window as any).setView('patient-medical-reports')}
                className="min-h-[44px] px-5 py-2.5 bg-white/10 hover:bg-white/20 border border-white/20 text-white rounded-xl font-medium text-sm transition-all flex items-center gap-2"
              >
                <FileText size={18} /> Lab Reports
              </button>
            </div>
          </div>

          {/* Live Patient Summary Cards */}
          <div className="grid grid-cols-2 gap-4 w-full xl:w-auto xl:min-w-[340px]">
            <div className="bg-white/10 p-4 rounded-2xl border border-white/15">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-medium text-[var(--color-mist)]">Upcoming Visits</span>
                <Calendar size={15} className="text-[var(--color-mist)]" />
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-display font-semibold text-white tabular-nums">
                  {appointmentCounts.upcoming}
                </span>
                <span className="text-xs text-[var(--color-mist)]">
                  {appointmentCounts.upcoming === 1 ? 'visit' : 'visits'}
                </span>
              </div>
              <p className="text-[11px] text-[var(--color-mist)] font-normal mt-1">
                {appointmentCounts.video > 0
                  ? `${appointmentCounts.video} video scheduled`
                  : appointments.length === 0
                    ? 'No visits scheduled'
                    : `${appointments.length} total recorded`}
              </p>
            </div>

            <div className="bg-white/10 p-4 rounded-2xl border border-white/15">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-medium text-[var(--color-mist)]">Active Meds</span>
                <Coins size={15} className="text-[var(--color-mist)]" />
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-display font-semibold text-white tabular-nums">
                  {dashboardMedicationStatus.meds.length}
                </span>
                <span className="text-xs text-[var(--color-mist)]">
                  {dashboardMedicationStatus.meds.length === 1 ? 'item' : 'items'}
                </span>
              </div>
              <p className="text-[11px] text-[var(--color-mist)] font-normal mt-1">
                {dashboardMedicationStatus.meds.length === 0
                  ? 'No active prescriptions'
                  : `${dashboardMedicationStatus.today.totalPoints} pts earned today`}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 4 Quick Action Services */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Emergency SOS */}
        <button
          type="button"
          onClick={() => setShowEmergencyModal(true)}
          className="card-olmera p-5 text-left hover:border-[var(--color-primary)] transition-all group flex items-start justify-between shadow-sm min-h-[132px]"
        >
          <div className="space-y-2">
            <div className="w-10 h-10 bg-[var(--color-surface-subtle)] text-[var(--color-primary)] rounded-xl flex items-center justify-center border border-[var(--color-line)] group-hover:scale-105 transition-transform">
              <AlertCircle size={20} />
            </div>
            <div>
              <h4 className="font-display font-semibold text-[var(--color-ink)] text-base">Emergency SOS</h4>
              <p className="text-xs text-[var(--color-muted)] mt-0.5">Ambulance dispatch &amp; urgent care</p>
            </div>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-primary)]">
              Emergency Desk →
            </span>
          </div>
          <span className="px-2 py-0.5 bg-[var(--color-surface-subtle)] text-[var(--color-muted)] border border-[var(--color-line)] text-[10px] font-semibold uppercase rounded-full">
            24/7
          </span>
        </button>

        {/* Symptom Guidance */}
        <button
          type="button"
          onClick={() => setShowAIModal(true)}
          className="card-olmera p-5 text-left hover:border-[var(--color-primary)] transition-all group flex items-start justify-between shadow-sm min-h-[132px]"
        >
          <div className="space-y-2">
            <div className="w-10 h-10 bg-[var(--color-surface-subtle)] text-[var(--color-primary)] rounded-xl flex items-center justify-center border border-[var(--color-line)] group-hover:scale-105 transition-transform">
              <Sparkles size={20} />
            </div>
            <div>
              <h4 className="font-display font-semibold text-[var(--color-ink)] text-base">Symptom Guidance</h4>
              <p className="text-xs text-[var(--color-muted)] mt-0.5">Prepare before speaking to a doctor</p>
            </div>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-primary)]">
              Open Guide →
            </span>
          </div>
          <span className="px-2 py-0.5 bg-[var(--color-surface-subtle)] text-[var(--color-muted)] border border-[var(--color-line)] text-[10px] font-semibold uppercase rounded-full">
            Intake
          </span>
        </button>

        {/* Concierge Care Support */}
        <button
          type="button"
          onClick={() => (window as any).setView('patient-support')}
          className="card-olmera p-5 text-left hover:border-[var(--color-primary)] transition-all group flex items-start justify-between shadow-sm min-h-[132px]"
        >
          <div className="space-y-2">
            <div className="w-10 h-10 bg-[var(--color-surface-subtle)] text-[var(--color-primary)] rounded-xl flex items-center justify-center border border-[var(--color-line)] group-hover:scale-105 transition-transform">
              <Smartphone size={20} />
            </div>
            <div>
              <h4 className="font-display font-semibold text-[var(--color-ink)] text-base">Care Concierge</h4>
              <p className="text-xs text-[var(--color-muted)] mt-0.5">Direct chat with care coordinators</p>
            </div>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-primary)] group-hover:translate-x-0.5 transition-transform">
              Open Support →
            </span>
          </div>
          <span className="px-2 py-0.5 bg-[var(--color-surface-subtle)] text-[var(--color-muted)] border border-[var(--color-line)] text-[10px] font-semibold uppercase rounded-full">
            Online
          </span>
        </button>

        {/* Digital Health Records */}
        <button
          onClick={() => (window as any).setView('patient-medical-reports')}
          className="card p-5 bg-[var(--color-surface)] border-[var(--color-line)] rounded-2xl text-left hover:border-[var(--color-primary)] transition-all group flex items-start justify-between shadow-sm"
        >
          <div className="space-y-2">
            <div className="w-10 h-10 bg-[var(--color-surface-subtle)] text-[var(--color-primary)] rounded-xl flex items-center justify-center border border-[var(--color-line)] group-hover:scale-105 transition-transform">
              <FileText size={20} />
            </div>
            <div>
              <h4 className="font-display font-semibold text-[var(--color-ink)] text-base">Medical Vault</h4>
              <p className="text-xs text-[var(--color-muted)] mt-0.5">Lab reports, prescriptions & scans</p>
            </div>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-primary)] group-hover:translate-x-0.5 transition-transform">
              Open Records →
            </span>
          </div>
          <span className="px-2 py-0.5 bg-[var(--color-surface-subtle)] text-[var(--color-muted)] border border-[var(--color-line)] text-[10px] font-semibold uppercase rounded-full">
            Secure
          </span>
        </button>
      </div>

      {/* Nearby Care & GPS Check-In Banner */}
      <section
        aria-label="Nearby hospitals and GPS check-in"
        className="card p-5 bg-[var(--color-surface)] border-[var(--color-line)] rounded-2xl shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4"
      >
        <div className="flex items-start sm:items-center gap-3.5">
          <div className="p-3 bg-[var(--color-primary-subtle)] text-[var(--color-primary)] rounded-xl border border-[var(--color-line)] shrink-0">
            <Compass size={22} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-primary)]">
                Nearby Care &amp; Check-In
              </span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/60 font-semibold">
                Live Map
              </span>
            </div>
            <h3 className="font-display font-semibold text-base text-[var(--color-ink)] mt-0.5">
              Find Hospitals &amp; Check In on Arrival
            </h3>
            <p className="text-xs text-[var(--color-muted)] mt-0.5 leading-relaxed">
              Get turn-by-turn directions across our hospital network with automatic arrival check-in.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0 w-full sm:w-auto">
          <button
            onClick={() => (window as any).setView('patient-location-map')}
            className="btn-primary px-4 text-xs rounded-xl flex items-center justify-center gap-1.5 flex-1 sm:flex-initial min-h-[44px]"
          >
            <Compass size={15} />
            <span>Open Map</span>
          </button>
          <button
            onClick={() => setShowLocationPrefsModal(true)}
            className="btn-outline px-4 text-xs rounded-xl flex items-center justify-center gap-1.5 min-h-[44px]"
            aria-label="Manage saved places and location privacy"
          >
            <MapPin size={15} />
            <span>Saved Places</span>
          </button>
        </div>
      </section>

      {/* Main Responsive Grid: 8 Cols Main Content + 4 Cols Clinical Sidebar */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
        {/* Left Column: Appointments, Vitals & Wellness (8 Cols) */}
        <div className="lg:col-span-8 space-y-6 lg:space-y-8">
          {/* My Appointments Section */}
          <section
            ref={appointmentsSectionRef}
            aria-labelledby="my-appointments-heading"
            className="card p-5 sm:p-7 bg-[var(--color-surface)] border-[var(--color-line)] rounded-3xl shadow-sm scroll-mt-24"
          >
            {/* Header Row */}
            <div className="flex flex-col gap-4 mb-5 pb-5 border-b border-[var(--color-line)]">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  <div className="p-2.5 bg-[var(--color-primary-subtle)] text-[var(--color-primary)] rounded-xl border border-[var(--color-line)] shrink-0">
                    <Calendar size={22} />
                  </div>
                  <div>
                    <h2
                      id="my-appointments-heading"
                      className="text-xl sm:text-2xl font-display font-semibold text-[var(--color-ink)] leading-tight"
                    >
                      My Appointments
                    </h2>
                    <p className="text-xs sm:text-sm text-[var(--color-muted)] font-ui mt-0.5">
                      View, reschedule, or prepare for your upcoming visits
                    </p>
                  </div>
                </div>

                <button
                  onClick={onBookNew}
                  className="btn-primary px-5 rounded-xl text-xs font-semibold transition-all inline-flex items-center justify-center gap-2 shrink-0 min-h-[44px]"
                >
                  <Plus size={16} /> Book Visit
                </button>
              </div>

              {/* Filter Tabs + Search Row */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div
                  role="tablist"
                  aria-label="Filter appointments"
                  className="inline-flex flex-nowrap overflow-x-auto max-w-full shrink-0 p-1 bg-[var(--color-surface-subtle)] rounded-xl text-xs font-medium border border-[var(--color-line)]"
                >
                  {[
                    { id: 'all' as const, label: 'All', count: appointmentCounts.all },
                    { id: 'upcoming' as const, label: 'Upcoming', count: appointmentCounts.upcoming },
                    { id: 'telemedicine' as const, label: 'Video Visits', count: appointmentCounts.video },
                  ].map((tab) => {
                    const selected = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        onClick={() => handleTabChange(tab.id)}
                        className={`shrink-0 whitespace-nowrap min-h-[38px] px-3.5 py-1.5 rounded-lg inline-flex items-center justify-center gap-1.5 transition-all duration-150 ${
                          selected
                            ? 'bg-[var(--color-primary)] text-white font-semibold shadow-sm'
                            : 'text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-surface)]/60'
                        }`}
                      >
                        <span>{tab.label}</span>
                        <span
                          className={`text-[11px] tabular-nums px-1.5 py-0.5 rounded-md leading-none ${
                            selected
                              ? 'bg-white/20 text-white'
                              : 'bg-[var(--color-surface)] text-[var(--color-muted)] border border-[var(--color-line)]'
                          }`}
                        >
                          {tab.count}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {appointments.length > 0 && (
                  <div className="relative flex-1 min-w-[200px] sm:max-w-[260px]">
                    <Search
                      size={15}
                      aria-hidden="true"
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)] pointer-events-none"
                    />
                    <input
                      type="search"
                      value={appointmentSearch}
                      onChange={(e) => handleSearchChange(e.target.value)}
                      placeholder="Search doctor or specialty..."
                      aria-label="Search appointments by doctor, specialty, status, or date"
                      className="w-full min-h-[40px] pl-9 pr-8 rounded-xl border border-[var(--color-line)] bg-[var(--color-bg)] text-[var(--color-ink)] placeholder:text-[var(--color-muted)]/80 text-xs font-ui focus:outline-none focus:border-[var(--color-primary)] focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/30 transition-colors"
                    />
                    {appointmentSearch && (
                      <button
                        type="button"
                        onClick={() => handleSearchChange('')}
                        aria-label="Clear appointment search"
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-lg text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Appointment Content */}
            {loading ? (
              <MedicareWaveLoader
                variant="card"
                text="Loading your appointments..."
                subtitle="Retrieving your scheduled visits and care team details"
                className="my-4"
              />
            ) : appointmentsError ? (
              <div className="py-12 px-6 text-center bg-[var(--color-surface-subtle)] rounded-2xl border border-dashed border-[var(--color-line)]">
                <div className="w-14 h-14 bg-[var(--color-surface)] rounded-2xl flex items-center justify-center mx-auto mb-4 border border-[var(--color-line)] text-[var(--color-rose)]">
                  <AlertCircle size={28} />
                </div>
                <h3 className="text-base font-display font-semibold text-[var(--color-ink)] mb-1">
                  Unable to load your appointments
                </h3>
                <p className="text-xs sm:text-sm text-[var(--color-muted)] mb-6 max-w-md mx-auto">
                  {appointmentsError}
                </p>
                <button
                  onClick={() => loadAppointments()}
                  className="btn-primary px-5 min-h-[44px] rounded-xl text-xs font-semibold transition-all inline-flex items-center gap-2"
                >
                  <Activity size={14} /> Try Again
                </button>
              </div>
            ) : filteredAppointments.length === 0 ? (
              <div className="py-12 px-6 text-center bg-[var(--color-surface-subtle)] rounded-2xl border border-dashed border-[var(--color-line)]">
                <div className="w-14 h-14 bg-[var(--color-surface)] rounded-2xl flex items-center justify-center mx-auto mb-4 border border-[var(--color-line)] text-[var(--color-muted)]">
                  <Calendar size={28} />
                </div>
                <h3 className="text-base font-display font-semibold text-[var(--color-ink)] mb-1">
                  {appointmentSearch.trim()
                    ? 'No matching appointments found'
                    : `No ${activeTab === 'telemedicine' ? 'video ' : activeTab === 'upcoming' ? 'upcoming ' : ''}appointments yet`}
                </h3>
                <p className="text-xs sm:text-sm text-[var(--color-muted)] mb-6 max-w-md mx-auto">
                  {appointmentSearch.trim()
                    ? 'Try a different doctor name, specialty, or clear your search filter.'
                    : 'Choose a specialty below or book your next visit with our care network.'}
                </p>

                {appointmentSearch.trim() ? (
                  <button
                    type="button"
                    onClick={() => handleSearchChange('')}
                    className="btn-outline px-5 min-h-[44px] text-xs font-semibold rounded-xl"
                  >
                    Clear Search
                  </button>
                ) : (
                  <>
                    {specialityCounts.length > 0 && (
                      <div className="flex flex-wrap justify-center gap-2 max-w-lg mx-auto mb-6">
                        {specialityCounts.map((spec) => (
                          <button
                            key={spec.name}
                            onClick={onBookNew}
                            className="px-3.5 py-2 bg-[var(--color-surface)] border border-[var(--color-line)] hover:border-[var(--color-primary)] rounded-xl text-xs font-medium text-[var(--color-ink)] transition-colors shadow-sm min-h-[40px]"
                          >
                            + {spec.label}
                          </button>
                        ))}
                      </div>
                    )}

                    <button
                      onClick={onBookNew}
                      className="inline-flex items-center gap-2 text-xs sm:text-sm font-medium text-[var(--color-primary)] hover:underline min-h-[40px]"
                    >
                      Browse all specialists &amp; hospitals →
                    </button>
                  </>
                )}
              </div>
            ) : (
              <>
                <div
                  key={`${activeTab}-${paginatedAppointments.currentPage}-${itemsPerPage}`}
                  className="space-y-3.5 animate-fadeIn"
                >
                  {paginatedAppointments.items.map((apt) => {
                    const isVideo =
                      apt.type === 'Tele-consultation' || apt.type === 'telemedicine';
                    const isClosed = apt.status === 'completed' || apt.status === 'cancelled';
                    const norm = normalizeAppointmentStatus(apt.status);
                    const stageIdx =
                      norm === 'completed' ? 3 :
                      norm === 'in_progress' ? 2 :
                      norm === 'confirmed' || norm === 'checked_in' ? 1 : 0;
                    const stageLabel =
                      norm === 'completed' ? 'Completed' :
                      norm === 'in_progress' ? 'In Progress' :
                      norm === 'confirmed' || norm === 'checked_in' ? 'Confirmed' : 'Scheduled';
                    const formattedDate = new Date(apt.appointment_date).toLocaleDateString('en-US', {
                      weekday: 'short',
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                    });

                    return (
                      <article
                        key={apt.id}
                        className="p-4 sm:p-5 bg-[var(--color-bg)] rounded-2xl border border-[var(--color-line)] hover:border-[var(--color-primary)]/70 transition-all duration-200"
                      >
                        <div className="flex flex-col gap-3.5">
                          {/* Doctor & Visit Summary */}
                          <div className="flex items-start gap-3.5 min-w-0">
                            <div
                              aria-hidden="true"
                              className="w-11 h-11 bg-[var(--color-primary-subtle)] text-[var(--color-primary)] rounded-xl flex items-center justify-center font-display font-semibold text-base shrink-0 border border-[var(--color-line)]"
                            >
                              {(apt.doctor.name?.trim() || 'Specialist Physician')
                                .replace(/^Dr\.?\s*/i, '')[0]
                                ?.toUpperCase() || 'D'}
                            </div>
                            <div className="flex-1 space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2 min-w-0">
                                <h3 className="text-base font-display font-semibold text-[var(--color-ink)] leading-snug">
                                  {apt.doctor.name?.trim() || 'Specialist Physician'}
                                </h3>
                                <span
                                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold capitalize whitespace-nowrap inline-flex items-center gap-1 shrink-0 ${getStatusColor(apt.status)}`}
                                >
                                  {apt.status === 'completed' && <CheckCircle2 size={11} />}
                                  {apt.status.replace('_', ' ')}
                                </span>
                              </div>

                              <p className="text-xs font-medium text-[var(--color-primary)]">
                                {apt.doctor.specialization || 'Specialist Physician'}
                              </p>

                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-xs text-[var(--color-muted)]">
                                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                                  <Calendar size={13} aria-hidden="true" className="shrink-0" />
                                  {formattedDate}
                                </span>
                                <span className="inline-flex items-center gap-1.5 tabular-nums whitespace-nowrap">
                                  <Clock size={13} aria-hidden="true" className="shrink-0" />
                                  {apt.appointment_time.slice(0, 5)}
                                </span>
                                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                                  {isVideo ? (
                                    <Video size={13} aria-hidden="true" className="text-[var(--color-primary)] shrink-0" />
                                  ) : (
                                    <User size={13} aria-hidden="true" className="text-[var(--color-primary)] shrink-0" />
                                  )}
                                  {isVideo ? 'Video Visit' : 'In-Person'}
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Actions */}
                          <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                setIntakeAppointment(apt);
                                setShowIntakeModal(true);
                              }}
                              className="btn-primary px-3.5 min-h-[40px] rounded-xl text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5 shadow-xs"
                              title="Prepare for your visit with guided intake"
                            >
                              <Sparkles size={14} className="text-[var(--color-mist)] shrink-0" />
                              <span>Pre-Visit Prep</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setSelectedAppointment(apt.id);
                                setDoctorName(apt.doctor.name);
                                setChatOpen(true);
                              }}
                              className="px-3 min-h-[40px] bg-[var(--color-surface)] border border-[var(--color-line)] hover:border-[var(--color-primary)] text-[var(--color-ink)] hover:text-[var(--color-primary)] rounded-xl text-xs font-medium whitespace-nowrap transition-colors inline-flex items-center gap-1.5"
                              aria-label={`Message ${apt.doctor.name}`}
                            >
                              <MessageCircle size={14} className="shrink-0" />
                              <span>Chat</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setNavigatingAppointment(apt)}
                              className="px-3 min-h-[40px] bg-[var(--color-surface)] border border-[var(--color-line)] hover:border-[var(--color-primary)] text-[var(--color-ink)] hover:text-[var(--color-primary)] rounded-xl text-xs font-medium whitespace-nowrap transition-colors inline-flex items-center gap-1.5"
                              aria-label={`Get directions for appointment with ${apt.doctor.name}`}
                            >
                              <Navigation size={13} className="shrink-0" />
                              <span>Directions</span>
                            </button>

                            {!isClosed && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReschedulingApt(apt.id);
                                  setShowRescheduleModal(true);
                                }}
                                className="px-3 min-h-[40px] bg-[var(--color-surface)] border border-[var(--color-line)] hover:border-[var(--color-primary)] text-[var(--color-ink)] rounded-xl text-xs font-medium whitespace-nowrap transition-colors"
                              >
                                Reschedule
                              </button>
                            )}

                            <div className="inline-flex items-center gap-1.5 ml-auto">
                              {!isClosed && (
                                <button
                                  type="button"
                                  onClick={() => cancelAppointment(apt.id)}
                                  className="min-w-[40px] min-h-[40px] bg-[var(--color-surface)] border border-[var(--color-line)] hover:border-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 rounded-xl transition-colors inline-flex items-center justify-center"
                                  aria-label={`Cancel appointment with ${apt.doctor.name}`}
                                  title="Cancel appointment"
                                >
                                  <Trash2 size={15} />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setViewingAppointment(apt)}
                                className="min-w-[40px] min-h-[40px] bg-[var(--color-surface)] border border-[var(--color-line)] hover:border-[var(--color-primary)] text-[var(--color-muted)] hover:text-[var(--color-ink)] rounded-xl transition-colors inline-flex items-center justify-center"
                                aria-label={`View details for appointment with ${apt.doctor.name}`}
                                title="View appointment details"
                              >
                                <MoreVertical size={15} />
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Calm Visit Progress Stepper */}
                        {apt.status !== 'cancelled' && (
                          <div className="mt-4 pt-3.5 border-t border-[var(--color-line)]/70">
                            <div className="flex items-center justify-between text-[11px] mb-2">
                              <span className="font-medium text-[var(--color-muted)]">Visit Progress</span>
                              <span
                                className={`font-semibold inline-flex items-center gap-1 ${
                                  norm === 'completed'
                                    ? 'text-emerald-700 dark:text-emerald-300'
                                    : 'text-[var(--color-primary)]'
                                }`}
                              >
                                {norm === 'completed' && <CheckCircle2 size={12} />}
                                {stageLabel} ({stageIdx + 1} of 4)
                              </span>
                            </div>
                            <ol
                              aria-label="Appointment progress steps"
                              className="grid grid-cols-4 gap-2 text-center"
                            >
                              {[
                                { label: 'Scheduled', done: stageIdx >= 0 },
                                { label: 'Confirmed', done: stageIdx >= 1 },
                                { label: 'In Progress', done: stageIdx >= 2 },
                                { label: 'Completed', done: stageIdx >= 3 },
                              ].map((step, idx) => (
                                <li key={step.label} className="space-y-1.5">
                                  <div
                                    aria-hidden="true"
                                    className={`h-1 rounded-full transition-colors ${
                                      step.done
                                        ? norm === 'completed'
                                          ? 'bg-emerald-600 dark:bg-emerald-400'
                                          : 'bg-[var(--color-primary)]'
                                        : 'bg-[var(--color-line)]'
                                    }`}
                                  />
                                  <span
                                    className={`text-[10px] sm:text-[11px] inline-flex items-center justify-center gap-0.5 ${
                                      idx === stageIdx
                                        ? 'font-semibold text-[var(--color-ink)]'
                                        : step.done
                                          ? 'font-medium text-[var(--color-primary)]'
                                          : 'text-[var(--color-muted)]'
                                    }`}
                                  >
                                    {step.done && idx < stageIdx && (
                                      <CheckCircle2 size={10} aria-hidden="true" />
                                    )}
                                    {step.label}
                                  </span>
                                </li>
                              ))}
                            </ol>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>

                {/* Pagination Bar */}
                <Pagination
                  currentPage={paginatedAppointments.currentPage}
                  totalItems={paginatedAppointments.totalItems}
                  pageSize={itemsPerPage}
                  pageSizeOptions={[5, 10, 15, 25]}
                  itemLabel="appointments"
                  idPrefix="dashboard-appointments"
                  onPageChange={handlePageChange}
                  onPageSizeChange={handlePageSizeChange}
                />
              </>
            )}
          </section>

          {/* Vitals & Biometric Tracking Panel */}
          <div className="card-olmera p-6 sm:p-8 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-4 mb-6 pb-4 border-b border-[var(--color-line)]">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-[var(--color-primary-subtle)] text-[var(--color-primary)] rounded-xl border border-[var(--color-line)]">
                  <Activity size={22} />
                </div>
                <div>
                  <h3 className="text-xl font-display font-semibold text-[var(--color-ink)]">
                    Recorded Vitals &amp; Health Readings
                  </h3>
                  <p className="text-xs sm:text-sm text-[var(--color-muted)] font-ui">
                    {extendedVitals?.recordedAt
                      ? `Last recorded ${new Date(extendedVitals.recordedAt).toLocaleString('en-IN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`
                      : 'Readings you log or your clinic records appear here'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                <span className="px-3 py-1 bg-[var(--color-surface-subtle)] text-[var(--color-muted)] text-xs font-medium rounded-full border border-[var(--color-line)]">
                  {extendedVitals || patientVitals ? 'Recorded' : 'No Readings Yet'}
                </span>
                <button
                  type="button"
                  onClick={() => setShowWearableModal(true)}
                  className="btn-primary min-h-[40px] px-4 text-xs font-semibold rounded-xl"
                >
                  Log Vitals
                </button>
              </div>
            </div>

            {extendedVitals || patientVitals ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
                <div className="p-3.5 bg-[var(--color-surface-subtle)] rounded-2xl border border-[var(--color-line)]">
                  <div className="flex items-center gap-1.5 text-[var(--color-primary)] mb-1.5">
                    <Activity size={14} />
                    <span className="text-[11px] font-medium text-[var(--color-muted)]">Blood Pressure</span>
                  </div>
                  <p className="text-lg font-display font-semibold text-[var(--color-ink)] tabular-nums">
                    {extendedVitals?.bloodPressureSystolic && extendedVitals?.bloodPressureDiastolic
                      ? `${extendedVitals.bloodPressureSystolic}/${extendedVitals.bloodPressureDiastolic}`
                      : patientVitals?.blood_pressure || '—'}
                  </p>
                  <p className="text-[10px] text-[var(--color-muted)] mt-0.5">
                    {(extendedVitals?.bloodPressureSystolic || patientVitals?.blood_pressure) ? 'mmHg' : 'Not recorded'}
                  </p>
                </div>

                <div className="p-3.5 bg-[var(--color-surface-subtle)] rounded-2xl border border-[var(--color-line)]">
                  <div className="flex items-center gap-1.5 text-[var(--color-primary)] mb-1.5">
                    <Activity size={14} />
                    <span className="text-[11px] font-medium text-[var(--color-muted)]">Pulse Rate</span>
                  </div>
                  <p className="text-lg font-display font-semibold text-[var(--color-ink)] tabular-nums">
                    {extendedVitals?.pulseBpm ?? patientVitals?.pulse ?? '—'}
                  </p>
                  <p className="text-[10px] text-[var(--color-muted)] mt-0.5">
                    {(extendedVitals?.pulseBpm ?? patientVitals?.pulse) !== undefined ? 'BPM' : 'Not recorded'}
                  </p>
                </div>

                <div className="p-3.5 bg-[var(--color-surface-subtle)] rounded-2xl border border-[var(--color-line)]">
                  <div className="flex items-center gap-1.5 text-[var(--color-primary)] mb-1.5">
                    <Droplets size={14} />
                    <span className="text-[11px] font-medium text-[var(--color-muted)]">SpO2</span>
                  </div>
                  <p className="text-lg font-display font-semibold text-[var(--color-ink)] tabular-nums">
                    {(extendedVitals?.spo2Percent ?? patientVitals?.spo2) !== undefined
                      ? `${extendedVitals?.spo2Percent ?? patientVitals?.spo2}%`
                      : '—'}
                  </p>
                  <p className="text-[10px] text-[var(--color-muted)] mt-0.5">
                    {(extendedVitals?.spo2Percent ?? patientVitals?.spo2) !== undefined ? 'Oxygen saturation' : 'Not recorded'}
                  </p>
                </div>

                <div className="p-3.5 bg-[var(--color-surface-subtle)] rounded-2xl border border-[var(--color-line)]">
                  <div className="flex items-center gap-1.5 text-[var(--color-primary)] mb-1.5">
                    <TrendingUp size={14} />
                    <span className="text-[11px] font-medium text-[var(--color-muted)]">Fasting Sugar</span>
                  </div>
                  <p className="text-lg font-display font-semibold text-[var(--color-ink)] tabular-nums">
                    {extendedVitals?.bloodGlucoseFasting ?? patientVitals?.blood_glucose_fasting ?? '—'}
                  </p>
                  <p className="text-[10px] text-[var(--color-muted)] mt-0.5">
                    {(extendedVitals?.bloodGlucoseFasting ?? patientVitals?.blood_glucose_fasting) !== undefined ? 'mg/dL' : 'Not recorded'}
                  </p>
                </div>

                <div className="p-3.5 bg-[var(--color-surface-subtle)] rounded-2xl border border-[var(--color-line)]">
                  <div className="flex items-center gap-1.5 text-[var(--color-primary)] mb-1.5">
                    <Activity size={14} />
                    <span className="text-[11px] font-medium text-[var(--color-muted)]">Daily Steps</span>
                  </div>
                  <p className="text-lg font-display font-semibold text-[var(--color-ink)] tabular-nums">
                    {(extendedVitals?.dailySteps ?? patientVitals?.daily_steps) !== undefined
                      ? Number(extendedVitals?.dailySteps ?? patientVitals?.daily_steps).toLocaleString('en-IN')
                      : '—'}
                  </p>
                  <p className="text-[10px] text-[var(--color-muted)] mt-0.5">
                    {(extendedVitals?.dailySteps ?? patientVitals?.daily_steps) !== undefined ? 'steps' : 'Not recorded'}
                  </p>
                </div>

                <div className="p-3.5 bg-[var(--color-surface-subtle)] rounded-2xl border border-[var(--color-line)]">
                  <div className="flex items-center gap-1.5 text-[var(--color-primary)] mb-1.5">
                    <Clock size={14} />
                    <span className="text-[11px] font-medium text-[var(--color-muted)]">Sleep Rest</span>
                  </div>
                  <p className="text-lg font-display font-semibold text-[var(--color-ink)] tabular-nums">
                    {extendedVitals?.sleepHours ?? patientVitals?.sleep_hours ?? '—'}
                  </p>
                  <p className="text-[10px] text-[var(--color-muted)] mt-0.5">
                    {(extendedVitals?.sleepHours ?? patientVitals?.sleep_hours) !== undefined ? 'hours' : 'Not recorded'}
                  </p>
                </div>
              </div>
            ) : (
              <div className="mb-6 p-6 rounded-2xl border border-dashed border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-center space-y-3">
                <p className="text-sm font-semibold text-[var(--color-ink)]">No vitals recorded yet</p>
                <p className="text-xs text-[var(--color-muted)] max-w-md mx-auto leading-relaxed">
                  No sample or placeholder metrics are shown here. Log your actual blood pressure, pulse, SpO2, sugar, steps, or sleep readings to save them to your chart.
                </p>
                <button
                  type="button"
                  onClick={() => setShowWearableModal(true)}
                  className="btn-outline min-h-[44px] px-5 text-xs font-semibold rounded-xl"
                >
                  Log Your First Reading
                </button>
              </div>
            )}

            {/* Quick Action Clinical Hub Controls */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-6">
              <button
                type="button"
                onClick={() => setShowConsentModal(true)}
                className="min-h-[56px] p-3 bg-[var(--color-surface-subtle)] hover:bg-[var(--color-primary)] hover:text-white rounded-xl border border-[var(--color-line)] text-left transition-all group"
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)] group-hover:text-white/80 block">
                  Data Sovereignty
                </span>
                <span className="text-xs font-semibold block mt-0.5">
                  Hospital Sharing Consent
                </span>
              </button>

              <button
                type="button"
                onClick={() => setShowFamilyModal(true)}
                className="min-h-[56px] p-3 bg-[var(--color-surface-subtle)] hover:bg-[var(--color-primary)] hover:text-white rounded-xl border border-[var(--color-line)] text-left transition-all group"
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)] group-hover:text-white/80 block">
                  Household Care
                </span>
                <span className="text-xs font-semibold block mt-0.5">
                  Family Health Profiles
                </span>
              </button>

              <button
                type="button"
                onClick={() => setShowWearableModal(true)}
                className="min-h-[56px] p-3 bg-[var(--color-surface-subtle)] hover:bg-[var(--color-primary)] hover:text-white rounded-xl border border-[var(--color-line)] text-left transition-all group"
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)] group-hover:text-white/80 block">
                  Health Readings
                </span>
                <span className="text-xs font-semibold block mt-0.5">
                  Log / Sync Vitals
                </span>
              </button>

              <button
                type="button"
                onClick={() => setShowPharmacyOrderModal(true)}
                className="min-h-[56px] p-3 bg-[var(--color-surface-subtle)] hover:bg-[var(--color-primary)] hover:text-white rounded-xl border border-[var(--color-line)] text-left transition-all group"
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)] group-hover:text-white/80 block">
                  Dispensary Network
                </span>
                <span className="text-xs font-semibold block mt-0.5">
                  Order Prescriptions
                </span>
              </button>
            </div>

            {/* Clinical Note Callout */}
            <div className="p-4 bg-[var(--color-surface-subtle)] rounded-2xl border border-[var(--color-line)]">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-primary)] mb-1">
                Attending Physician Note
              </p>
              <p className="text-xs sm:text-sm text-[var(--color-ink)] leading-relaxed">
                {patientVitals?.clinical_note
                  ? patientVitals.clinical_note
                  : 'No attending physician note has been recorded yet.'}
              </p>
            </div>
          </div>
        </div>

        {/* Right Column: Clinical Sidebar (4 Cols) */}
        <div className="lg:col-span-4 space-y-6">
          {/* Urgent Support Quick Card */}
          <div className="bg-[var(--color-primary)] rounded-3xl p-6 text-white border border-[var(--color-line)] shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <span className="px-3 py-1 bg-white/10 rounded-full text-[10px] font-semibold uppercase tracking-wider text-[var(--color-mist)]">
                Emergency Hotline
              </span>
              <AlertCircle size={20} className="text-[var(--color-mist)]" />
            </div>
            <div>
              <h3 className="text-xl font-display font-semibold">Immediate Assistance</h3>
              <p className="text-xs text-[var(--color-mist)] mt-1 leading-relaxed">
                Connect directly with the 24/7 Olmera emergency and hospital triage network.
              </p>
            </div>
            <div className="space-y-2 pt-1">
              <button
                onClick={() => setShowEmergencyModal(true)}
                className="w-full py-3 bg-white text-[var(--color-primary)] hover:bg-[var(--color-surface-subtle)] rounded-xl font-medium text-xs transition-all shadow-sm flex items-center justify-center gap-2"
              >
                <AlertCircle size={16} /> Dispatch Ambulance / SOS
              </button>
              <a
                href="tel:108"
                className="w-full py-2.5 bg-white/10 hover:bg-white/20 border border-white/20 text-white rounded-xl font-medium text-xs transition-all flex items-center justify-center gap-2"
              >
                <Phone size={14} /> Dial 108 Emergency
              </a>
            </div>
          </div>

          {/* Active Prescriptions & Medications Tracker */}
          <div className="card p-6 bg-[var(--color-surface)] border-[var(--color-line)] rounded-3xl shadow-sm space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--color-line)] gap-2">
              <div className="flex items-center gap-2 text-[var(--color-ink)] font-display font-semibold text-base min-w-0">
                <Pill size={18} className="text-[var(--color-primary)] shrink-0" />
                <span className="truncate">Active Prescriptions</span>
              </div>
              <button
                onClick={() => (window as any).setView('patient-prescriptions')}
                className="text-xs font-medium text-[var(--color-primary)] hover:underline shrink-0"
              >
                View All
              </button>
            </div>

            {/* Live completion & reward status indicator */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--color-primary-subtle)] border border-[var(--color-line)] text-xs">
              <span className={`font-semibold inline-flex items-center gap-1.5 ${dashboardMedicationStatus.today.allTaken ? 'text-emerald-700 dark:text-emerald-300' : 'text-[var(--color-ink)]'}`}>
                <CheckCircle2 size={14} className={dashboardMedicationStatus.today.allTaken ? 'text-emerald-600' : 'text-[var(--color-primary)]'} />
                {dashboardMedicationStatus.today.allTaken
                  ? 'All doses taken today (+2 bonus)'
                  : `${dashboardMedicationStatus.today.takenCount} of ${dashboardMedicationStatus.today.totalScheduled} doses taken`}
              </span>
              <span className="font-semibold text-[var(--color-primary)] tabular-nums">
                {dashboardMedicationStatus.today.totalPoints} pts today
              </span>
            </div>

            <div className="space-y-3">
              {dashboardMedicationStatus.meds.length === 0 ? (
                <p className="text-xs text-[var(--color-muted)] p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)]">
                  No doctor-approved prescriptions yet.
                </p>
              ) : (
                dashboardMedicationStatus.meds.slice(0, 3).map((med) => (
                  <div key={med.id} className="p-3 bg-[var(--color-surface-subtle)] rounded-xl border border-[var(--color-line)]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-sm text-[var(--color-ink)] truncate">
                        {med.name} {med.dosage}
                      </span>
                      <span className="px-2 py-0.5 bg-[var(--color-surface)] border border-[var(--color-line)] text-[var(--color-primary)] rounded text-[10px] font-medium shrink-0">
                        {med.defaultTimes?.[0] || 'Daily'}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--color-muted)] mt-1 truncate">
                      {med.frequency} • {med.prescribingDoctor || 'Approved Physician'}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Recent Lab Reports Widget */}
          <div className="card p-6 bg-[var(--color-surface)] border-[var(--color-line)] rounded-3xl shadow-sm space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--color-line)]">
              <div className="flex items-center gap-2 text-[var(--color-ink)] font-display font-semibold text-base">
                <FileText size={18} className="text-[var(--color-primary)]" />
                <span>Recent Diagnostics</span>
              </div>
              <button
                onClick={() => (window as any).setView('patient-medical-reports')}
                className="text-xs font-medium text-[var(--color-primary)] hover:underline"
              >
                All Reports
              </button>
            </div>

            <div className="space-y-2.5">
              {medicalReports.length > 0 ? (
                medicalReports.map((report, i) => (
                  <div
                    key={i}
                    onClick={() => (window as any).setView('patient-medical-reports')}
                    className="p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] hover:border-[var(--color-primary)] cursor-pointer transition-all flex items-center justify-between"
                  >
                    <div>
                      <p className="text-xs font-medium text-[var(--color-ink)] truncate max-w-[180px]">{report.title}</p>
                      <p className="text-[10px] text-[var(--color-muted)] mt-0.5">
                        {new Date(report.uploaded_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                      </p>
                    </div>
                    <ChevronRight size={16} className="text-[var(--color-muted)]" />
                  </div>
                ))
              ) : (
                <div className="p-4 bg-[var(--color-surface-subtle)] rounded-xl border border-dashed border-[var(--color-line)] text-center space-y-2">
                  <p className="text-xs text-[var(--color-muted)]">No lab reports uploaded yet.</p>
                  <button
                    type="button"
                    onClick={() => (window as any).setView('patient-medical-reports')}
                    className="btn-outline min-h-[38px] px-4 text-xs font-semibold rounded-xl"
                  >
                    Upload Report
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Quick Hospital Services 4-Pills Grid */}
          <div className="card p-6 bg-[var(--color-surface)] border-[var(--color-line)] rounded-3xl shadow-sm space-y-3">
            <h4 className="font-semibold text-xs uppercase tracking-wider text-[var(--color-muted)]">
              Clinical Facilities
            </h4>
            <div className="grid grid-cols-2 gap-2.5">
              {[
                { label: 'Bed Tracking', icon: Bed, view: 'hospitals' },
                { label: 'Pharmacy', icon: Pill, view: 'patient-prescriptions' },
                { label: 'Telehealth', icon: Video, view: 'telemedicine' },
                { label: 'Lab Tests', icon: TestTube2, view: 'patient-medical-reports' },
              ].map((svc, i) => (
                <button
                  key={i}
                  onClick={() => (window as any).setView(svc.view)}
                  className="p-3 rounded-xl bg-[var(--color-surface-subtle)] hover:bg-[var(--color-surface)] border border-[var(--color-line)] hover:border-[var(--color-primary)] text-left transition-all group"
                >
                  <svc.icon size={18} className="text-[var(--color-primary)] mb-1.5 group-hover:scale-105 transition-transform" />
                  <p className="text-xs font-medium text-[var(--color-ink)]">{svc.label}</p>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* AI Triage Modal */}
      {showAIModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
          <div className="bg-[var(--color-surface)] text-[var(--color-ink)] w-full max-w-lg rounded-3xl p-6 sm:p-8 shadow-2xl border border-[var(--color-line)] animate-scaleIn">
            <div className="flex items-center justify-between mb-6 pb-4 border-b border-[var(--color-line)]">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 bg-[var(--color-surface-subtle)] text-[var(--color-primary)] rounded-2xl flex items-center justify-center border border-[var(--color-line)]">
                  <Sparkles size={24} />
                </div>
                <div>
                  <h3 className="text-xl font-display font-semibold">Olmera Clinical Triage</h3>
                  <p className="text-xs text-[var(--color-muted)]">AI-guided initial assessment</p>
                </div>
              </div>
              <button
                onClick={() => {
                  setShowAIModal(false);
                  setAiAnalysis(null);
                }}
                className="p-2 hover:bg-[var(--color-surface-subtle)] rounded-xl transition-colors text-[var(--color-muted)] hover:text-[var(--color-ink)]"
              >
                <X size={20} />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label className="text-xs font-medium text-[var(--color-muted)] block mb-1.5">
                  Describe symptoms, severity, and duration:
                </label>
                <textarea
                  id="ai-symptoms-input"
                  placeholder="e.g. Mild persistent headache since 2 days, slight fatigue..."
                  className="w-full p-3.5 bg-[var(--color-surface-subtle)] border border-[var(--color-line)] rounded-2xl focus:border-[var(--color-primary)] outline-none transition-all text-sm min-h-[110px]"
                />
              </div>

              {aiAnalysis ? (
                <div className="p-4 bg-[var(--color-surface-subtle)] rounded-2xl border border-[var(--color-line)] text-xs sm:text-sm text-[var(--color-ink)] whitespace-pre-wrap leading-relaxed">
                  {aiAnalysis}
                </div>
              ) : analyzing ? (
                <MedicareWaveLoader 
                  variant="card" 
                  text="Analyzing reported symptoms..." 
                  subtitle="Evaluating clinical guidelines and telemetry patterns"
                  className="my-2 border-none bg-transparent shadow-none"
                />
              ) : (
                <button
                  onClick={() => {
                    const input = (document.getElementById('ai-symptoms-input') as HTMLTextAreaElement)?.value || '';
                    runAIAnalysis(input);
                  }}
                  className="btn-primary w-full py-3.5 rounded-xl font-medium text-xs transition-all flex items-center justify-center gap-2"
                >
                  <Sparkles size={16} /> Run Clinical Triage
                </button>
              )}

              <p className="text-[10px] text-[var(--color-muted)] text-center leading-relaxed">
                Notice: AI Triage is for preliminary guidance only and does not substitute a licensed clinical consultation. In emergency, call 108.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Emergency Modal - High-Precision GPS SOS & Live Sharing */}
      <EmergencySOSModal
        isOpen={showEmergencyModal}
        onClose={() => setShowEmergencyModal(false)}
        patientId={user?.uid || ''}
        patientName={patientName}
        onAmbulanceDispatched={(loc) => {
          console.info('Emergency ambulance dispatched to:', loc);
        }}
      />

      {/* Appointment GPS Navigation & Campus Check-In Modal */}
      {navigatingAppointment && (
        <AppointmentNavigationModal
          isOpen={!!navigatingAppointment}
          onClose={() => setNavigatingAppointment(null)}
          appointmentId={navigatingAppointment.id}
          patientId={user?.uid || ''}
          doctorName={navigatingAppointment.doctor?.name || 'Clinical Specialist'}
          hospitalName="Olmera Center for Health"
          hospitalId="hosp-center-01"
          appointmentDate={navigatingAppointment.appointment_date}
          appointmentTime={navigatingAppointment.appointment_time}
          onCheckInCompleted={(result) => {
            console.info('Campus check-in result:', result);
          }}
        />
      )}

      {/* Patient Saved Locations & Location Privacy Preferences */}
      <PatientLocationPreferencesModal
        isOpen={showLocationPrefsModal}
        onClose={() => setShowLocationPrefsModal(false)}
        userId={user?.uid || ''}
      />

      {/* Reschedule Modal */}
      {showRescheduleModal && reschedulingApt && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
          <div className="bg-[var(--color-surface)] text-[var(--color-ink)] w-full max-w-md rounded-3xl p-6 shadow-2xl border border-[var(--color-line)] animate-scaleIn space-y-4">
            <div className="flex justify-between items-center border-b border-[var(--color-line)] pb-3">
              <h3 className="font-display font-semibold text-lg">Reschedule Consultation</h3>
              <button onClick={() => setShowRescheduleModal(false)} className="text-[var(--color-muted)] hover:text-[var(--color-ink)]">
                <X size={18} />
              </button>
            </div>
            <div>
              <label className="text-xs font-medium text-[var(--color-muted)] block mb-1">Select New Date</label>
              <input type="date" id="reschedule-date" className="w-full p-2.5 bg-[var(--color-surface-subtle)] border border-[var(--color-line)] rounded-xl text-sm outline-none" />
            </div>
            <div>
              <label className="text-xs font-medium text-[var(--color-muted)] block mb-1">Select New Time</label>
              <input type="time" id="reschedule-time" className="w-full p-2.5 bg-[var(--color-surface-subtle)] border border-[var(--color-line)] rounded-xl text-sm outline-none" />
            </div>
            <div className="flex gap-2 pt-2">
              <button onClick={() => setShowRescheduleModal(false)} className="btn-outline flex-1 py-2.5 text-xs rounded-xl">Cancel</button>
              <button 
                onClick={() => {
                  const d = (document.getElementById('reschedule-date') as HTMLInputElement)?.value;
                  const t = (document.getElementById('reschedule-time') as HTMLInputElement)?.value;
                  if (d && t) handleReschedule(reschedulingApt, d, t);
                }} 
                className="btn-primary flex-1 py-2.5 text-xs rounded-xl"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Appointment Detail Modal */}
      {viewingAppointment && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
          <div className="bg-[var(--color-surface)] text-[var(--color-ink)] w-full max-w-md rounded-3xl p-6 shadow-2xl border border-[var(--color-line)] animate-scaleIn space-y-4">
            <div className="flex justify-between items-center border-b border-[var(--color-line)] pb-3">
              <h3 className="font-display font-semibold text-lg">Consultation Details</h3>
              <button onClick={() => setViewingAppointment(null)} className="text-[var(--color-muted)] hover:text-[var(--color-ink)]">
                <X size={18} />
              </button>
            </div>
            <div className="space-y-2 text-xs">
              <p><strong className="text-[var(--color-muted)]">Specialist:</strong> {viewingAppointment.doctor.name}</p>
              <p><strong className="text-[var(--color-muted)]">Specialization:</strong> {viewingAppointment.doctor.specialization}</p>
              <p><strong className="text-[var(--color-muted)]">Date & Time:</strong> {viewingAppointment.appointment_date} at {viewingAppointment.appointment_time}</p>
              <p><strong className="text-[var(--color-muted)]">Type:</strong> {viewingAppointment.type || 'In-person'}</p>
              <p><strong className="text-[var(--color-muted)]">Status:</strong> <span className="capitalize">{viewingAppointment.status}</span></p>
              {viewingAppointment.notes && (
                <p><strong className="text-[var(--color-muted)]">Notes:</strong> {viewingAppointment.notes}</p>
              )}
            </div>
            <button onClick={() => setViewingAppointment(null)} className="btn-outline w-full py-2.5 text-xs rounded-xl mt-4">
              Close
            </button>
          </div>
        </div>
      )}

      {/* Doctor Chat Drawer / Modal */}
      {chatOpen && selectedAppointment && (
        <Chat
          appointmentId={selectedAppointment}
          doctorName={doctorName || 'Specialist Physician'}
          isOpen={chatOpen}
          onClose={() => setChatOpen(false)}
        />
      )}

      {/* AI Pre-Consultation Intake Modal */}
      {showIntakeModal && (
        <AIPreConsultationModal
          isOpen={showIntakeModal}
          onClose={() => setShowIntakeModal(false)}
          doctorName={intakeAppointment?.doctor.name || 'Specialist Physician'}
          specialty={intakeAppointment?.doctor.specialization || 'Clinical Outpatient'}
          appointmentId={intakeAppointment?.id || ''}
        />
      )}

      {/* Consent Management Modal */}
      {showConsentModal && (
        <ConsentManagementModal
          isOpen={showConsentModal}
          onClose={() => setShowConsentModal(false)}
        />
      )}

      {/* Family Health Management Modal */}
      {showFamilyModal && (
        <FamilyManagementModal
          isOpen={showFamilyModal}
          onClose={() => setShowFamilyModal(false)}
          onSelectMemberForBooking={() => {
            onBookNew();
          }}
        />
      )}

      {/* Wearable & Platform Sync Modal */}
      {showWearableModal && (
        <WearableSyncModal
          isOpen={showWearableModal}
          onClose={() => setShowWearableModal(false)}
          onVitalsSynced={(entry) => {
            setExtendedVitals(entry);
            void loadPatientVitals();
          }}
        />
      )}

      {/* Prescription Pharmacy Order Modal */}
      {showPharmacyOrderModal && (
        <PharmacyOrderModal
          isOpen={showPharmacyOrderModal}
          onClose={() => setShowPharmacyOrderModal(false)}
          prescriptionItems={dashboardMedicationStatus.meds.map((m) => ({
            name: m.name,
            dosage: m.dosage,
          }))}
        />
      )}

    </div>
  );
}
