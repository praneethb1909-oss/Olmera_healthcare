import { useEffect, useState, useCallback } from 'react';
import { db } from '../lib/firebase';
import { collection, query, where, getDocs, doc, getDoc, updateDoc, limit, orderBy } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { 
  Calendar, Clock, User, MessageCircle, Check, X, FileText, TestTube2, 
  ChevronRight, Activity, Bell, Pill, Users, TrendingUp, DollarSign, 
  Briefcase, ShieldCheck, XCircle, Zap, AlertCircle 
} from 'lucide-react';
import { Chat } from './Chat';
import { MedicalBackground } from './MedicalBackground';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import { DoctorHierarchyConsole } from './clinical/DoctorHierarchyConsole';
import { DoctorPhoneVerificationModal } from './telecalling/DoctorPhoneVerificationModal';
import { SecureTelecallPanel } from './telecalling/SecureTelecallPanel';
import { Pagination } from './common/Pagination';
import { usePagination } from '../hooks/usePagination';
import {
  fetchDoctorPhoneStatus,
  startDoctorPhoneReverification,
} from '../services/telecalling/telecallingClient';
import {
  emergencyAppointmentService,
  EmergencyAppointmentRequest,
} from '../services/clinical/emergencyAppointmentService';
import {
  AppointmentStatus,
  normalizeAppointmentStatus,
  transitionAppointmentStatus,
} from '../services/clinical/appointmentService';
import { partnerService } from '../services/clinical/partnerService';
import { OrderLabTestModal } from './clinical/OrderLabTestModal';

interface Appointment {
  id: string;
  appointment_date: string;
  appointment_time: string;
  status: AppointmentStatus;
  notes: string | null;
  patient_id: string;
  patient: {
    full_name: string;
    phone: string;
  };
}

function isPermissionDenied(error: any): boolean {
  return (
    error?.code === 'permission-denied' ||
    /insufficient permission/i.test(String(error?.message || ''))
  );
}

export function DoctorPortal() {
  const { user, hospitalId } = useAuth();
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [doctorInfo, setDoctorInfo] = useState<any>(null);
  const [selectedAppointment, setSelectedAppointment] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [permissionError, setPermissionError] = useState(false);
  const [phoneVerified, setPhoneVerified] = useState<boolean>(true);
  const [maskedDoctorPhone, setMaskedDoctorPhone] = useState<string | null>(null);
  const [showPhoneModal, setShowPhoneModal] = useState(false);
  const [isReverifyingPhone, setIsReverifyingPhone] = useState(false);
  const [emergencyRequests, setEmergencyRequests] = useState<EmergencyAppointmentRequest[]>([]);
  const [emgResponseNotes, setEmgResponseNotes] = useState<Record<string, string>>({});
  const [labModalApt, setLabModalApt] = useState<Appointment | null>(null);
  const [labToast, setLabToast] = useState<string | null>(null);
  const [completedLabCount, setCompletedLabCount] = useState(0);

  useEffect(() => {
    const syncLabs = () => {
      const completed = partnerService.getRequisitions().filter(r => r.status === 'completed');
      setCompletedLabCount(completed.length);
    };
    syncLabs();
    return partnerService.subscribe(syncLabs);
  }, []);

  useEffect(() => {
    const loadEmg = () => {
      setEmergencyRequests(
        emergencyAppointmentService.getAllRequests().filter((r) => r.status === 'pending')
      );
    };
    loadEmg();
    return emergencyAppointmentService.subscribe(loadEmg);
  }, []);

  const handleRespondEmergency = async (reqId: string, decision: 'accepted' | 'rejected') => {
    await emergencyAppointmentService.respondToEmergencyRequest(
      reqId,
      {
        id: user?.uid || 'doc-sr-01',
        name: doctorInfo?.name || user?.displayName || 'Attending Physician',
        email: user?.email || undefined,
      },
      decision,
      emgResponseNotes[reqId]
    );
  };

  // Stats
  const [stats, setStats] = useState({
    today: 0,
    upcoming: 0,
    completed: 0
  });

  const loadDoctorInfo = useCallback(async () => {
    if (!user) return;
    try {
      const statusPromise = fetchDoctorPhoneStatus(user.uid).catch(() => null);
      const byUserId = await getDocs(query(
        collection(db, 'doctors'),
        where('user_id', '==', user.uid),
        limit(1)
      ));
      let docData: any = null;
      if (!byUserId.empty) {
        docData = { ...byUserId.docs[0].data(), id: byUserId.docs[0].id };
        setDoctorInfo(docData);
      }

      const status = await statusPromise;
      const isAlreadyVerified = Boolean(status?.verified || docData?.phoneVerified);
      const resolvedMasked = status?.maskedPhone || docData?.phoneMasked || null;

      setPhoneVerified(isAlreadyVerified);
      setMaskedDoctorPhone(resolvedMasked);

      if (isAlreadyVerified) {
        // Permanently suppress mandatory verification popup for confirmed doctors
        setShowPhoneModal(false);
        setIsReverifyingPhone(false);
      } else {
        setIsReverifyingPhone(false);
        setShowPhoneModal(true);
      }
    } catch (error) {
      console.error('Error loading doctor info:', error);
      setError('Failed to load doctor profile.');
    }
  }, [user]);

  const loadAppointments = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setError(null);
      setPermissionError(false);
      
      // Resolve the doctor document (used for display metadata only).
      let doctorId: string | null = null;
      
      const byUserId = await getDocs(query(
        collection(db, 'doctors'),
        where('user_id', '==', user.uid),
        limit(1)
      ));
      
      if (!byUserId.empty) {
        const docData = byUserId.docs[0].data();
        doctorId = byUserId.docs[0].id;
        setDoctorInfo({ ...docData, id: doctorId });
      } else if (user.email) {
        const byEmail = await getDocs(query(
          collection(db, 'doctors'),
          where('email', '==', user.email),
          limit(1)
        ));
        if (!byEmail.empty) {
          const docData = byEmail.docs[0].data();
          doctorId = byEmail.docs[0].id;
          setDoctorInfo({ ...docData, id: doctorId });
        }
      }

      // Fetch the schedule using fields that are statically provable against the
      // appointments read rule: doctor_user_id (canonical auth uid) and doctor_id
      // (legacy case where the doctor document id equals the auth uid). Filtering by
      // the doctor document id (doctorId) is NOT provable for Firestore list queries
      // and is rejected with "Missing or insufficient permissions", so it is avoided.
      const allDocs: any[] = [];
      const appointmentsData: Appointment[] = [];
      const seenIds = new Set<string>();
      const scheduleQueries = [
        query(collection(db, 'appointments'), where('doctor_user_id', '==', user.uid)),
        query(collection(db, 'appointments'), where('doctor_id', '==', user.uid)),
      ];

      for (const scheduleQuery of scheduleQueries) {
        try {
          const snap = await getDocs(scheduleQuery);
          snap.docs.forEach((d) => {
            if (!seenIds.has(d.id)) {
              seenIds.add(d.id);
              allDocs.push(d);
            }
          });
        } catch (queryError: any) {
          // A permission failure on the primary schedule query is fatal and surfaced;
          // any other per-query failure is logged and skipped.
          if (isPermissionDenied(queryError)) throw queryError;
          console.warn('Appointment sub-query failed:', queryError);
        }
      }

      // Sort combined results
      allDocs.sort((a, b) => {
        const dateA = (a.data().appointment_date || '') + 'T' + (a.data().appointment_time || '');
        const dateB = (b.data().appointment_date || '') + 'T' + (b.data().appointment_time || '');
        return dateA.localeCompare(dateB);
      });

      for (const appointmentDoc of allDocs) {
        const aptData = appointmentDoc.data();
        let patientData = { full_name: 'Unknown Patient', phone: '' };
        if (aptData.patient_id) {
          try {
            const patientDoc = await getDoc(doc(db, 'patients', aptData.patient_id));
            if (patientDoc.exists()) {
              patientData = patientDoc.data() as any;
            }
          } catch (patientError) {
            // A patient record outside the doctor's scope must not take down the whole
            // schedule; fall back to a neutral placeholder for that row only.
            console.warn('Unable to load patient record for appointment:', appointmentDoc.id, patientError);
          }
        }

        appointmentsData.push({
          id: appointmentDoc.id,
          appointment_date: aptData.appointment_date || '',
          appointment_time: aptData.appointment_time || '',
          status: normalizeAppointmentStatus(aptData.status),
          notes: aptData.notes || null,
          patient_id: aptData.patient_id || '',
          patient: {
            full_name: patientData.full_name || 'Unknown Patient',
            phone: patientData.phone || ''
          }
        });
      }

      setAppointments(appointmentsData);

      const todayStr = new Date().toISOString().split('T')[0];
      const todayCount = allDocs.filter(d => d.data().appointment_date === todayStr).length;
      const upcomingCount = allDocs.filter(d => d.data().appointment_date > todayStr && d.data().status !== 'cancelled').length;
      const completedCount = allDocs.filter(d => d.data().status === 'completed').length;

      setStats({
        today: todayCount,
        upcoming: upcomingCount,
        completed: completedCount
      });
    } catch (error: any) {
      console.error('Error loading appointments:', error);
      if (isPermissionDenied(error)) {
        setPermissionError(true);
        setError('Your account does not have permission to view this clinical schedule.');
      } else {
        setError(`Failed to load clinical schedule: ${error.message || 'Unknown error'}`);
      }
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadDoctorInfo();
    loadAppointments();
  }, [loadDoctorInfo, loadAppointments]);

  const updateAppointmentStatus = async (appointmentId: string, newStatus: AppointmentStatus) => {
    try {
      const res = await transitionAppointmentStatus(
        appointmentId,
        newStatus,
        'doctor',
        user?.uid || doctorInfo?.id || 'doctor'
      );
      if (!res.success) {
        setError(res.error || 'Unable to update appointment status.');
        return;
      }
      setAppointments(prev => {
        const updated = prev.map(apt =>
          apt.id === appointmentId ? { ...apt, status: newStatus } : apt
        );
        const todayStr = new Date().toISOString().split('T')[0];
        setStats({
          today: updated.filter(d => d.appointment_date === todayStr).length,
          upcoming: updated.filter(d => d.appointment_date > todayStr && d.status !== 'cancelled').length,
          completed: updated.filter(d => d.status === 'completed').length,
        });
        return updated;
      });
    } catch (error) {
      console.error('Error updating appointment:', error);
    }
  };

  const formatTime = (timeString: string) => timeString.slice(0, 5);

  const handleConsult = (aptId: string) => {
    (window as any).setView('doctor-prescriptions');
  };

  const handleHistory = (patientId: string) => {
    (window as any).setView('doctor-patients');
  };

  const upcomingAppointments = appointments.filter(apt => {
    const aptDate = new Date(apt.appointment_date + 'T' + apt.appointment_time);
    const today = new Date();
    today.setHours(0,0,0,0);
    return aptDate >= today && apt.status !== 'cancelled';
  });

  const queuePagination = usePagination(upcomingAppointments, 5);

  if (loading) {
    return (
      <MedicareWaveLoader 
        variant="card" 
        text="Synchronizing Clinical Workstation..." 
        subtitle="Connecting patient records, appointment schedules, and telemedicine queues"
        className="my-12 min-h-[380px]"
      />
    );
  }

  if (error) {
    return (
      <div className="card p-12 text-center max-w-2xl mx-auto mt-10">
        <div className="bg-red-50 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
          <AlertCircle className="text-red-600 w-8 h-8" />
        </div>
        <h3 className="text-xl font-bold text-slate-800 mb-2">
          {permissionError ? 'Access Restricted' : 'Access Error'}
        </h3>
        <p className="text-slate-500 mb-6">{error}</p>
        {permissionError && (
          <p className="text-slate-500 mb-6 text-sm">
            If you are a doctor, make sure your account is approved and linked to a hospital.
            Contact your hospital administrator to verify your role and access.
          </p>
        )}
        <button onClick={() => window.location.reload()} className="btn-primary">
          {permissionError ? 'Retry' : 'Retry Connection'}
        </button>
      </div>
    );
  }

  const totalRevenue = stats.completed * 1200;

  console.log('DoctorPortal is rendering its main content');

  return (
    <div className="space-y-8 relative min-h-screen pb-12">
      <MedicalBackground />
      
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 relative z-10">
        <div>
          <h1 className="text-4xl font-black text-slate-900 dark:text-white tracking-tight mb-2">
            Welcome back, <span className="text-[var(--color-primary)]">Dr. {doctorInfo?.name?.replace(/^Dr\.\s*/i, '')?.split(' ').pop() || user?.displayName?.replace(/^Dr\.\s*/i, '') || user?.email?.split('@')[0] || 'Practitioner'}</span>
          </h1>
          <p className="text-slate-500 dark:text-slate-400 font-medium max-w-lg">Your clinical workstation is optimized and ready for today's sessions.</p>
        </div>
        
        <div className="flex items-center gap-4">
          <button
            type="button"
            data-testid="doctor-phone-manage-btn"
            onClick={() => {
              if (phoneVerified) {
                startDoctorPhoneReverification().catch(() => {});
                setIsReverifyingPhone(true);
              } else {
                setIsReverifyingPhone(false);
              }
              setShowPhoneModal(true);
            }}
            className="px-3.5 py-2 bg-white dark:bg-slate-800 rounded-2xl border border-slate-100 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:border-[var(--color-primary)] transition-all shadow-sm flex items-center gap-2 min-h-[44px]"
          >
            <ShieldCheck size={15} className={phoneVerified ? 'text-emerald-600' : 'text-amber-600'} />
            <span>
              {phoneVerified
                ? `Calling Line: ${maskedDoctorPhone || 'Verified'} · Change Number`
                : 'Verify Mobile for Calling'}
            </span>
          </button>
          <button 
            onClick={() => (window as any).setView('doctor-notifications')}
            className="p-3 bg-white dark:bg-slate-800 rounded-2xl border border-slate-100 dark:border-slate-700 text-slate-400 hover:text-blue-600 transition-all shadow-sm relative group"
          >
            <Bell size={20} />
            <span className="absolute top-2 right-2 w-2 h-2 bg-red-500 rounded-full border-2 border-white dark:border-slate-800"></span>
          </button>
          <div className="flex items-center gap-3 bg-white dark:bg-slate-800 p-2 pr-4 rounded-2xl border border-slate-100 dark:border-slate-700 shadow-sm">
            <div className="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center text-white font-bold shadow-lg shadow-blue-200 dark:shadow-none">
              {doctorInfo?.name?.charAt(0) || 'D'}
            </div>
            <div className="hidden sm:block">
              <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none mb-1">Clinic Active</p>
              <p className="text-sm font-bold text-slate-900 dark:text-white leading-none">Olmera Care Network</p>
            </div>
          </div>
        </div>
      </div>

      {completedLabCount > 0 && (
        <div
          data-testid="completed-lab-ready-banner"
          className="relative z-10 px-5 py-3.5 rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] shadow-sm flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[var(--color-primary-soft)] text-[var(--color-primary)] flex items-center justify-center shrink-0">
              <TestTube2 size={18} />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[var(--color-ink)]">
                {completedLabCount} Completed Lab {completedLabCount === 1 ? 'Report' : 'Reports'} Ready
              </p>
              <p className="text-xs text-[var(--color-muted)]">
                Diagnostic findings are finalized and ready for clinical review.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => (window as any).setView('doctor-medical-reports')}
            className="btn-primary px-4 py-2 text-xs font-semibold min-h-[44px] flex items-center gap-1.5 shrink-0"
          >
            <span>View Reports</span>
            <ChevronRight size={15} />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 relative z-10">
        {[
          { label: "Today's Queue", value: stats.today, icon: Users, color: 'blue', trend: '+12%' },
          { label: "Upcoming", value: stats.upcoming, icon: Clock, color: 'amber', trend: 'Live' },
          { label: "Completed", value: stats.completed, icon: Check, color: 'emerald', trend: '98%' },
          { label: "Patient Satisfaction", value: "94%", icon: Activity, color: 'indigo', trend: 'High' }
        ].map((item, idx) => (
          <div key={idx} className="card p-6 group hover:border-blue-200 transition-all duration-500 overflow-hidden relative">
            <div className={`absolute -right-4 -bottom-4 opacity-5 group-hover:opacity-10 transition-opacity text-${item.color}-600`}>
              <item.icon size={100} />
            </div>
            <div className="flex items-center justify-between mb-4 relative z-10">
              <div className={`p-3 bg-${item.color}-50 dark:bg-${item.color}-900/20 rounded-2xl text-${item.color}-600 group-hover:bg-${item.color}-600 group-hover:text-white transition-all duration-500`}>
                <item.icon size={24} />
              </div>
              <span className={`text-[10px] font-black px-2 py-1 bg-${item.color}-50 dark:bg-${item.color}-900/20 text-${item.color}-600 rounded-lg uppercase tracking-widest`}>
                {item.trend}
              </span>
            </div>
            <p className="text-slate-500 dark:text-slate-400 text-xs font-bold uppercase tracking-[0.15em] mb-1 relative z-10">{item.label}</p>
            <h3 className="text-3xl font-black text-slate-900 dark:text-white relative z-10 tracking-tight">{item.value}</h3>
          </div>
        ))}
      </div>

      {emergencyRequests.length > 0 && (
        <div className="card p-6 bg-rose-50/60 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-800 rounded-3xl space-y-4 relative z-10">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-display font-semibold text-rose-900 dark:text-rose-200 flex items-center gap-2">
                <AlertCircle size={18} /> Emergency Appointment Requests Queue ({emergencyRequests.length})
              </h2>
              <p className="text-xs text-rose-800/80 dark:text-rose-300/80">
                Pending urgent requests submitted for Sundays or non-working days. Explicit approval is required to confirm.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {emergencyRequests.map((req) => (
              <div key={req.id} className="p-4 rounded-2xl bg-[var(--color-surface)] border border-[var(--color-line)] space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold text-sm text-[var(--color-ink)]">{req.patientName}</p>
                    <p className="text-xs text-[var(--color-muted)]">
                      Requested: {req.requestedDate} at {req.requestedTime}
                    </p>
                  </div>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    req.isLifeThreatening ? 'bg-rose-600 text-white' : 'bg-amber-100 text-amber-800'
                  }`}>
                    {req.severity}
                  </span>
                </div>
                <div className="text-xs text-[var(--color-ink)] space-y-1">
                  <p><strong>Problem:</strong> {req.problem}</p>
                  <p><strong>Symptoms:</strong> {req.symptoms}</p>
                  <p><strong>Started:</strong> {req.symptomStart} • <strong>Immediate care:</strong> {req.immediateAttentionRequired ? 'Yes' : 'No'}</p>
                </div>
                <input
                  type="text"
                  value={emgResponseNotes[req.id] || ''}
                  onChange={(e) => setEmgResponseNotes((prev) => ({ ...prev, [req.id]: e.target.value }))}
                  placeholder="Optional note to patient..."
                  className="w-full px-3 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-xs"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleRespondEmergency(req.id, 'accepted')}
                    className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold min-h-[38px]"
                  >
                    Accept Request
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRespondEmergency(req.id, 'rejected')}
                    className="flex-1 py-2 rounded-xl border border-rose-300 text-rose-600 hover:bg-rose-50 text-xs font-semibold min-h-[38px]"
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 relative z-10">
        <div className="lg:col-span-2 space-y-8">
          <div className="card p-8">
             <div className="flex items-center justify-between mb-8">
                <div>
                  <h3 className="font-black text-slate-900 dark:text-white flex items-center gap-2 text-xl tracking-tight">
                    <Clock size={24} className="text-blue-600" />
                    Clinical Queue
                  </h3>
                  <p className="text-sm text-slate-500 font-medium mt-1">Real-time patient timeline for today.</p>
                </div>
                <button 
                  onClick={() => (window as any).setView('doctor-appointments')}
                  className="text-blue-600 dark:text-blue-400 text-sm font-bold flex items-center gap-2 hover:underline group"
                >
                  View Full Schedule <ChevronRight size={16} className="group-hover:translate-x-1 transition-transform" />
                </button>
             </div>
             
             <div className="space-y-6 relative before:absolute before:left-6 before:top-2 before:bottom-2 before:w-px before:bg-slate-100 dark:before:bg-slate-800">
                {queuePagination.items.length > 0 ? (
                  queuePagination.items.map((apt, i) => (
                    <div key={apt.id} className="relative pl-12 group">
                       <div className={`absolute left-4 top-1 w-4 h-4 rounded-full border-4 border-white dark:border-slate-900 shadow-sm transition-all duration-300 group-hover:scale-125 ${i === 0 ? 'bg-blue-600 ring-4 ring-blue-100' : 'bg-slate-200'}`}></div>
                       <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-5 bg-white dark:bg-slate-800/50 rounded-3xl border border-slate-100 dark:border-slate-800 group-hover:border-blue-200 transition-all shadow-sm hover:shadow-md">
                          <div className="flex items-center gap-4">
                             <div className="w-14 h-14 bg-slate-50 dark:bg-slate-900 rounded-2xl flex items-center justify-center text-slate-400 group-hover:bg-blue-600 group-hover:text-white transition-all duration-500 shadow-inner">
                                <User size={28} />
                             </div>
                             <div>
                                <h4 className="font-black text-slate-900 dark:text-white tracking-tight text-lg">{apt.patient.full_name}</h4>
                                <div className="flex flex-wrap items-center gap-2 mt-1 text-[10px] font-black text-slate-400 uppercase tracking-widest">
                                   <span className="flex items-center gap-1.5 bg-[var(--color-surface-subtle)] px-2 py-1 rounded-lg text-[var(--color-primary)]"><Clock size={12} /> {formatTime(apt.appointment_time)}</span>
                                   <span className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg ${
                                     apt.status === 'completed' ? 'bg-emerald-100 text-emerald-700' :
                                     apt.status === 'in_progress' ? 'bg-[var(--color-primary)]/15 text-[var(--color-primary)]' :
                                     apt.status === 'confirmed' || apt.status === 'checked_in' ? 'bg-emerald-50 text-emerald-600' :
                                     'bg-amber-50 text-amber-700'
                                   }`}>
                                     {apt.status === 'completed' && <Check size={11} />}
                                     {apt.status.replace('_', ' ')}
                                   </span>
                                </div>
                             </div>
                          </div>
                          <div className="flex flex-wrap gap-2">
                             {apt.status === 'scheduled' && (
                               <button
                                 onClick={() => updateAppointmentStatus(apt.id, 'confirmed')}
                                 className="btn-primary px-4 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl min-h-[40px]"
                               >
                                 Confirm
                               </button>
                             )}
                             {(apt.status === 'confirmed' || apt.status === 'checked_in') && (
                               <button
                                 onClick={() => updateAppointmentStatus(apt.id, 'in_progress')}
                                 className="btn-primary px-4 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl min-h-[40px]"
                               >
                                 Start
                               </button>
                             )}
                             {(apt.status === 'confirmed' || apt.status === 'checked_in' || apt.status === 'in_progress') && (
                               <button
                                 onClick={() => updateAppointmentStatus(apt.id, 'completed')}
                                 className="px-4 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white min-h-[40px] inline-flex items-center gap-1"
                               >
                                 <Check size={13} /> Complete
                               </button>
                             )}
                             <button
                               onClick={() => setLabModalApt(apt)}
                               className="btn-outline px-3.5 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl min-h-[40px] inline-flex items-center gap-1"
                               title="Order Lab Test"
                             >
                               <TestTube2 size={13} /> Order Lab
                             </button>
                             <button 
                               onClick={() => handleHistory(apt.patient_id)}
                               className="btn-secondary px-4 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl min-h-[40px]"
                             >
                               History
                             </button>
                             <button 
                               onClick={() => handleConsult(apt.id)}
                               className="btn-primary px-4 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl min-h-[40px]"
                             >
                               Consult
                             </button>
                          </div>
                       </div>
                       <div className="mt-3">
                         <SecureTelecallPanel
                           appointment={{
                             id: apt.id,
                             status: apt.status,
                             date: apt.appointment_date,
                             time: apt.appointment_time,
                             patientName: apt.patient.full_name,
                           }}
                           role="doctor"
                           doctorPhoneVerified={phoneVerified}
                           onRequireDoctorVerification={() => setShowPhoneModal(true)}
                         />
                       </div>
                    </div>
                  ))
                ) : (
                  <div className="text-center py-12 bg-slate-50 dark:bg-slate-800/50 rounded-3xl border border-dashed border-slate-200">
                     <Calendar size={48} className="mx-auto text-slate-300 mb-4" />
                     <p className="text-slate-400 font-bold">No patients in queue for today</p>
                  </div>
                )}
             </div>
             {upcomingAppointments.length > 0 && (
               <Pagination
                 currentPage={queuePagination.currentPage}
                 totalItems={queuePagination.totalItems}
                 pageSize={queuePagination.pageSize}
                 pageSizeOptions={[5, 10, 15, 25]}
                 itemLabel="appointments"
                 idPrefix="doctor-portal-queue"
                 onPageChange={queuePagination.setPage}
                 onPageSizeChange={queuePagination.setPageSize}
               />
             )}
          </div>

          {/* Junior-Senior-Specialist Clinical Workflow Console */}
          <DoctorHierarchyConsole 
            currentDoctorId={doctorInfo?.id} 
            doctorRole="senior"
          />

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
            <div className="card p-6 border-none shadow-xl shadow-slate-100 dark:shadow-none border-b-4 border-b-blue-500 group cursor-pointer hover:-translate-y-1 transition-all">
              <div className="flex items-center justify-between mb-4">
                <div className="p-2 bg-blue-50 text-blue-600 rounded-xl group-hover:scale-110 transition-transform">
                  <Calendar size={20} strokeWidth={2.5} />
                </div>
                <span className="text-[10px] font-black text-slate-400">TODAY</span>
              </div>
              <h4 className="text-2xl font-black text-slate-900 dark:text-white">{stats.today}</h4>
              <p className="text-xs font-bold text-slate-500 uppercase mt-1">Pending Visits</p>
            </div>
            <div className="card p-6 border-none shadow-xl shadow-slate-100 dark:shadow-none border-b-4 border-b-emerald-500 group cursor-pointer hover:-translate-y-1 transition-all">
              <div className="flex items-center justify-between mb-4">
                <div className="p-2 bg-emerald-50 text-emerald-600 rounded-xl group-hover:scale-110 transition-transform">
                  <Check size={20} strokeWidth={2.5} />
                </div>
                <span className="text-[10px] font-black text-slate-400">REVENUE</span>
              </div>
              <h4 className="text-2xl font-black text-slate-900 dark:text-white">₹ {(totalRevenue/1000).toFixed(1)}k</h4>
              <p className="text-xs font-bold text-slate-500 uppercase mt-1">Daily Earnings</p>
            </div>
            <div className="card p-6 border-none shadow-xl shadow-slate-100 dark:shadow-none border-b-4 border-b-purple-500 group cursor-pointer hover:-translate-y-1 transition-all">
              <div className="flex items-center justify-between mb-4">
                <div className="p-2 bg-purple-50 text-purple-600 rounded-xl group-hover:scale-110 transition-transform">
                  <DollarSign size={20} strokeWidth={2.5} />
                </div>
                <span className="text-[10px] font-black text-slate-400">EST.</span>
              </div>
              <h4 className="text-2xl font-black text-slate-900 dark:text-white">₹ 12.5k</h4>
              <p className="text-xs font-bold text-slate-500 uppercase mt-1">Monthly Projected</p>
            </div>
          </div>
        </div>

        <div className="space-y-8">
          <div className="card p-8 bg-gradient-to-br from-blue-600 to-indigo-700 text-white border-none shadow-2xl relative overflow-hidden group">
             <div className="absolute top-0 right-0 p-6 opacity-10 group-hover:scale-125 transition-transform duration-700">
                <FileText size={100} />
             </div>
             <h3 className="text-xl font-black mb-6 flex items-center gap-3 relative z-10">
                <Zap size={24} className="text-blue-400" />
                Quick Notes
             </h3>
             <textarea 
                className="w-full bg-white/5 border border-white/10 rounded-2xl p-4 text-sm font-medium focus:ring-4 focus:ring-blue-500/20 focus:border-blue-500 outline-none transition-all placeholder:text-slate-400 text-white relative z-10 mb-6 min-h-[120px] custom-scrollbar"
                placeholder="Jot down clinical observations..."
             ></textarea>
             <button className="w-full bg-white text-blue-600 py-4 rounded-2xl font-black uppercase tracking-widest text-xs relative z-10 shadow-xl hover:bg-blue-50 transition-colors">
                Sync with EHR
             </button>
          </div>

          <div className="card p-8 group overflow-hidden relative border-t-8 border-t-emerald-500">
             <div className="absolute -right-4 -top-4 p-4 text-emerald-500 opacity-5 group-hover:scale-110 transition-transform">
                <DollarSign size={100} strokeWidth={3} />
             </div>
             <h3 className="font-black text-slate-900 dark:text-white mb-6 flex items-center gap-3">
                <TrendingUp size={24} className="text-emerald-500" />
                Weekly Performance
             </h3>
             <div className="space-y-6">
                <div className="flex items-center justify-between">
                   <span className="text-sm font-bold text-slate-500 dark:text-slate-400">Patient Retention</span>
                   <span className="text-lg font-black text-slate-900 dark:text-white">86%</span>
                </div>
                <div className="w-full h-3 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                   <div className="h-full bg-emerald-500 w-[86%] rounded-full shadow-lg shadow-emerald-500/50"></div>
                </div>
                <div className="flex justify-between text-[10px] font-black uppercase tracking-widest text-slate-400">
                   <span>Benchmark: 80%</span>
                   <span className="text-emerald-500">Exceeding Goal</span>
                </div>
             </div>
          </div>

          <div className="card p-8">
            <h3 className="font-black text-slate-900 dark:text-white mb-6 flex items-center gap-3">
              <Briefcase size={24} className="text-blue-600" />
              Quick Modules
            </h3>
            <div className="grid grid-cols-2 gap-4">
              {[
                { label: 'Prescriptions', icon: Pill, id: 'doctor-prescriptions' },
                { label: 'Lab Reports', icon: TestTube2, id: 'doctor-medical-reports' },
                { label: 'Patients', icon: Users, id: 'doctor-patients' },
                { label: 'Team Chat', icon: MessageCircle, id: 'chat' }
              ].map((action, idx) => (
                <button
                  key={idx}
                  onClick={() => (window as any).setView(action.id)}
                  className="flex flex-col items-center justify-center p-6 rounded-[2rem] bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800 hover:border-blue-200 hover:bg-white transition-all group shadow-sm hover:shadow-md"
                >
                  <action.icon className="text-slate-400 group-hover:text-blue-600 group-hover:scale-110 transition-all duration-500 mb-3" size={28} />
                  <span className="text-[10px] font-black text-slate-500 dark:text-slate-400 uppercase tracking-widest group-hover:text-slate-900 dark:group-hover:text-white transition-colors">{action.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {selectedAppointment && (
        <Chat
          appointmentId={selectedAppointment}
          doctorName={doctorInfo?.name || 'Doctor'}
          isOpen={chatOpen}
          onClose={() => {
            setChatOpen(false);
            setSelectedAppointment(null);
          }}
        />
      )}

      <DoctorPhoneVerificationModal
        isOpen={showPhoneModal}
        isReverification={isReverifyingPhone}
        existingMaskedPhone={maskedDoctorPhone}
        mandatory={!phoneVerified}
        onVerified={masked => {
          setPhoneVerified(true);
          setMaskedDoctorPhone(masked);
          setShowPhoneModal(false);
        }}
        onClose={() => {
          if (phoneVerified) setShowPhoneModal(false);
        }}
      />

      {labToast && (
        <div className="fixed bottom-6 right-6 z-50 px-5 py-3.5 rounded-2xl bg-emerald-600 text-white text-xs font-semibold shadow-xl flex items-center gap-2">
          <Check size={16} />
          <span>{labToast}</span>
        </div>
      )}

      <OrderLabTestModal
        isOpen={Boolean(labModalApt)}
        onClose={() => setLabModalApt(null)}
        lockedPatient={
          labModalApt
            ? {
                id: labModalApt.patient_id,
                full_name: labModalApt.patient.full_name,
                phone: labModalApt.patient.phone,
              }
            : null
        }
        appointmentId={labModalApt?.id}
        referringDoctorId={doctorInfo?.id || user?.uid || 'doc-1'}
        referringDoctorName={doctorInfo?.name || user?.displayName || 'Attending Physician'}
        hospitalId={hospitalId || undefined}
        onSubmitted={(req) => {
          const labSuffix = req.assignedLabName ? ` • Assigned to ${req.assignedLabName}` : '';
          setLabToast(`Lab request (${req.id}) sent for ${req.patientName}${labSuffix}.`);
          setTimeout(() => setLabToast(null), 5000);
        }}
      />
    </div>
  );
}
