import { useEffect, useState, useCallback } from 'react';
import { db } from '../lib/firebase';
import { collection, query, where, getDocs, doc, getDoc, updateDoc, orderBy } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { 
  Calendar, Clock, User, Phone, CheckCircle2, XCircle, 
  Search, ChevronRight, Filter, MoreVertical, FileText, 
  MessageCircle, AlertCircle, MapPin, Navigation
} from 'lucide-react';
import { MedicalBackground } from './MedicalBackground';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import { maskPhone } from '../utils/masking';
import { AppointmentNavigationModal } from './location/AppointmentNavigationModal';
import { SecureTelecallPanel } from './telecalling/SecureTelecallPanel';
import {
  AppointmentStatus,
  normalizeAppointmentStatus,
  transitionAppointmentStatus,
} from '../services/clinical/appointmentService';
import { Pagination } from './common/Pagination';
import { usePagination } from '../hooks/usePagination';

interface Appointment {
  id: string;
  appointment_date: string;
  appointment_time: string;
  status: AppointmentStatus;
  notes: string | null;
  patient_id: string;
  hospital_id: string;
  doctor_name?: string;
  checked_in?: boolean;
  patient: {
    full_name: string;
    phone: string;
    email: string;
  };
  hospital?: {
    name: string;
  };
}

export function MyAppointments() {
  const { user, role } = useAuth();
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [error, setError] = useState<string | null>(null);
  const [activeNavAppointment, setActiveNavAppointment] = useState<Appointment | null>(null);

  const loadAppointments = useCallback(async () => {
    if (!user) return;

    try {
      setLoading(true);
      setError(null);

      // 1. Resolve doctorId if role is doctor
      let doctorId: string | null = null;
      if (role === 'doctor') {
        const byUserId = await getDocs(query(
          collection(db, 'doctors'),
          where('user_id', '==', user.uid)
        ));
        if (!byUserId.empty) {
          doctorId = byUserId.docs[0].id;
        }
      }

      // 2. Fetch appointments
      const q = role === 'doctor' && doctorId
        ? query(collection(db, 'appointments'), where('doctor_id', '==', doctorId))
        : query(collection(db, 'appointments'), where('patient_id', '==', user.uid));

      const snapshot = await getDocs(q);
      console.log('MyAppointments found:', snapshot.size);
      const apts: Appointment[] = [];

      for (const d of snapshot.docs) {
        const data = d.data();
        
        // Fetch Patient details
        let patientData = { full_name: 'Unknown Patient', phone: 'N/A', email: 'N/A' };
        if (data.patient_id) {
          const pDoc = await getDoc(doc(db, 'patients', data.patient_id));
          if (pDoc.exists()) patientData = pDoc.data() as any;
        }

        // Fetch Hospital details
        let hospitalData = { name: 'Olmera Care Center' };
        if (data.hospital_id) {
          const hDoc = await getDoc(doc(db, 'hospitals', data.hospital_id));
          if (hDoc.exists()) hospitalData = hDoc.data() as any;
        }

        apts.push({
          id: d.id,
          appointment_date: data.appointment_date,
          appointment_time: data.appointment_time,
          status: normalizeAppointmentStatus(data.status),
          notes: data.notes,
          patient_id: data.patient_id,
          hospital_id: data.hospital_id,
          doctor_name: data.doctor_name,
          checked_in: Boolean(data.checked_in),
          patient: patientData,
          hospital: hospitalData
        });
      }

      setAppointments(apts);
    } catch (err: any) {
      console.error('Error loading appointments:', err);
      setError(`Could not retrieve appointment history: ${err.message || 'Unknown error'}`);
    } finally {
      setLoading(false);
    }
  }, [user, role]);

  useEffect(() => {
    loadAppointments();
  }, [loadAppointments]);

  const updateStatus = async (id: string, newStatus: AppointmentStatus) => {
    try {
      setError(null);
      const res = await transitionAppointmentStatus(
        id,
        newStatus,
        role || 'patient',
        user?.uid || 'unknown'
      );
      if (!res.success) {
        setError(res.error || 'Unable to update appointment status.');
        return;
      }
      setAppointments(prev => prev.map(a => a.id === id ? { ...a, status: newStatus } : a));
    } catch (err: any) {
      console.error('Error updating status:', err);
      setError(err?.message || 'Error updating appointment status.');
    }
  };

  const filteredAppointments = appointments.filter(apt => {
    const matchesSearch =
      apt.patient.full_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (apt.doctor_name || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      apt.id.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesStatus = statusFilter === 'all' || apt.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  const aptPagination = usePagination(filteredAppointments, 5, `${searchTerm}|${statusFilter}`);

  const isDoctorOrAdmin = role === 'doctor' || role === 'admin';

  if (loading) {
    return (
      <MedicareWaveLoader 
        variant="card" 
        text="Loading Clinical Records..." 
        subtitle="Retrieving verified appointments and clinical queue..."
        className="my-12 min-h-[360px]"
      />
    );
  }

  return (
    <div className="space-y-8 animate-fadeIn relative pb-12">
      <MedicalBackground />
      
      <div className="relative z-10">
        <h1 className="text-3xl font-black text-[var(--color-ink)] tracking-tight mb-2">
          Clinical <span className="text-[var(--color-primary)]">Schedule</span>
        </h1>
        <p className="text-[var(--color-muted)] font-medium">Manage and review all patient appointments and consultations.</p>
      </div>

      <div className="flex flex-col md:flex-row gap-4 relative z-10">
        <div className="flex-1 relative">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={18} />
          <input 
            type="text" 
            placeholder="Search by patient name or appointment ID..." 
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="input-field pl-12 py-4 shadow-sm w-full"
          />
        </div>
        <div className="flex gap-4">
          <div className="relative min-w-[160px]">
            <Filter className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={18} />
            <select 
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="input-field pl-12 py-4 shadow-sm w-full appearance-none"
            >
              <option value="all">All Status</option>
              <option value="scheduled">Scheduled</option>
              <option value="confirmed">Confirmed</option>
              <option value="checked_in">Checked In</option>
              <option value="in_progress">In Progress</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>
        </div>
      </div>

      {filteredAppointments.length === 0 ? (
        <div className="card p-20 text-center relative z-10">
          <div className="bg-[var(--color-surface-subtle)] w-20 h-20 rounded-3xl flex items-center justify-center mx-auto mb-6 text-[var(--color-muted)]">
            <Calendar size={40} />
          </div>
          <h3 className="text-xl font-bold text-[var(--color-ink)] mb-2">No Appointments Found</h3>
          <p className="text-[var(--color-muted)]">Your search criteria didn't match any clinical records.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 relative z-10">
          {aptPagination.items.map((apt) => (
            <div key={apt.id} className="card p-0 overflow-hidden group hover:border-[var(--color-primary)] transition-all duration-300">
              <div className="flex flex-col lg:flex-row">
                <div className="lg:w-64 p-6 bg-[var(--color-surface-subtle)] border-b lg:border-b-0 lg:border-r border-[var(--color-line)] flex flex-col justify-center items-center text-center">
                  <div className="w-16 h-16 bg-[var(--color-primary)] rounded-2xl flex items-center justify-center text-white mb-4 shadow-lg">
                    <Calendar size={32} />
                  </div>
                  <p className="text-lg font-black text-[var(--color-ink)] leading-none">
                    {new Date(apt.appointment_date).toLocaleDateString('en-US', { day: 'numeric', month: 'short' })}
                  </p>
                  <p className="text-sm font-bold text-[var(--color-primary)] mt-1 uppercase tracking-widest">{apt.appointment_time}</p>
                  <div className={`mt-4 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-tighter inline-flex items-center gap-1 ${
                    apt.status === 'completed' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300' :
                    apt.status === 'confirmed' || apt.status === 'checked_in' ? 'bg-emerald-50 text-emerald-700' :
                    apt.status === 'in_progress' ? 'bg-[var(--color-primary)]/15 text-[var(--color-primary)]' :
                    apt.status === 'scheduled' ? 'bg-amber-50 text-amber-700' :
                    'bg-red-50 text-red-600'
                  }`}>
                    {apt.status === 'completed' && <CheckCircle2 size={12} />}
                    {apt.status.replace('_', ' ')}
                  </div>
                </div>

                <div className="flex-1 p-6 lg:p-8">
                  <div className="flex flex-col md:flex-row md:items-start justify-between gap-6">
                    <div className="space-y-4">
                      <div className="flex items-center gap-4">
                        <div className="w-12 h-12 bg-[var(--color-surface-subtle)] rounded-xl flex items-center justify-center text-[var(--color-muted)]">
                          <User size={24} />
                        </div>
                        <div>
                          <h3 className="text-xl font-black text-[var(--color-ink)] tracking-tight">
                            {role === 'patient' ? (apt.doctor_name || 'Consulting Specialist') : apt.patient.full_name}
                          </h3>
                          <div className="flex items-center gap-3 mt-1">
                            <span className="text-xs font-bold text-[var(--color-muted)] flex items-center gap-1">
                              <Phone size={12} /> {maskPhone(apt.patient.phone)}
                            </span>
                            <span className="text-[var(--color-line)]">•</span>
                            <span className="text-xs font-bold text-[var(--color-muted)] flex items-center gap-1">
                              <MapPin size={12} /> {apt.hospital?.name}
                            </span>
                          </div>
                        </div>
                      </div>
                      
                      <div className="bg-[var(--color-surface-subtle)] p-4 rounded-2xl border border-[var(--color-line)]">
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                          <p className="text-[10px] font-black text-[var(--color-muted)] uppercase tracking-widest">Chief Complaint / Notes</p>
                          {(apt as any).family_member_name && (
                            <span className="px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 text-[10px] font-bold">
                              For: {(apt as any).family_member_name} ({(apt as any).family_member_relationship})
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-slate-600 dark:text-slate-300 font-medium italic mb-3">
                          "{apt.notes || 'Routine clinical outpatient consultation.'}"
                        </p>

                        {/* Queue & Waiting Time Management */}
                        <div className="pt-2 border-t border-[var(--color-line)] flex flex-wrap items-center justify-between gap-3 text-xs">
                          <div className="flex flex-wrap items-center gap-3">
                            <span className="px-2.5 py-1 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 rounded-lg font-bold">
                              Queue Token #0{((apt.id.charCodeAt(apt.id.length - 1) || 3) % 9) + 1}
                            </span>
                            <span className="text-[var(--color-muted)] flex items-center gap-1 text-[11px]">
                              <Clock size={12} className="text-[var(--color-primary)]" /> 
                              Est. Waiting Time: ~{10 + ((apt.id.charCodeAt(0) || 4) % 15)} mins
                            </span>
                          </div>

                          {role === 'patient' && apt.status !== 'completed' && apt.status !== 'cancelled' && (
                            <div className="flex items-center gap-2">
                              {(apt as any).checked_in ? (
                                <span className="inline-flex items-center gap-1 px-3 py-1 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 rounded-xl font-bold text-xs border border-emerald-200 dark:border-emerald-800">
                                  <CheckCircle2 size={13} /> Checked In at Hospital
                                </span>
                              ) : (
                                <button
                                  onClick={() => setActiveNavAppointment(apt)}
                                  className="px-3 py-1.5 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-white rounded-xl font-bold text-xs shadow-sm transition-all flex items-center gap-1.5 active:scale-95"
                                >
                                  <Navigation size={12} />
                                  <span>Directions & Campus Check-In</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2 lg:flex-col lg:items-end">
                      {isDoctorOrAdmin && apt.status === 'scheduled' && (
                        <>
                          <button
                            onClick={() => updateStatus(apt.id, 'confirmed')}
                            className="btn-primary px-5 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl shadow-sm min-h-[44px]"
                          >
                            Confirm
                          </button>
                          <button
                            onClick={() => updateStatus(apt.id, 'cancelled')}
                            className="btn-outline px-5 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl border-red-200 text-red-600 hover:bg-red-50 min-h-[44px]"
                          >
                            Cancel
                          </button>
                        </>
                      )}
                      {isDoctorOrAdmin && (apt.status === 'confirmed' || apt.status === 'checked_in') && (
                        <>
                          <button
                            onClick={() => updateStatus(apt.id, 'in_progress')}
                            className="btn-primary px-5 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl shadow-sm min-h-[44px]"
                          >
                            Start Consultation
                          </button>
                          <button
                            onClick={() => updateStatus(apt.id, 'completed')}
                            className="px-5 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm min-h-[44px]"
                          >
                            Mark Complete
                          </button>
                          <button
                            onClick={() => updateStatus(apt.id, 'cancelled')}
                            className="btn-outline px-5 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl border-red-200 text-red-600 hover:bg-red-50 min-h-[44px]"
                          >
                            Cancel
                          </button>
                        </>
                      )}
                      {isDoctorOrAdmin && apt.status === 'in_progress' && (
                        <>
                          <button
                            onClick={() => updateStatus(apt.id, 'completed')}
                            className="px-5 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm min-h-[44px] flex items-center gap-1.5"
                          >
                            <CheckCircle2 size={14} /> Mark Complete
                          </button>
                          <button
                            onClick={() => updateStatus(apt.id, 'cancelled')}
                            className="btn-outline px-5 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl border-red-200 text-red-600 hover:bg-red-50 min-h-[44px]"
                          >
                            Cancel
                          </button>
                        </>
                      )}
                      {!isDoctorOrAdmin && (apt.status === 'scheduled' || apt.status === 'confirmed') && (
                        <button
                          onClick={() => updateStatus(apt.id, 'cancelled')}
                          className="btn-outline px-5 py-2.5 text-xs font-bold uppercase tracking-wider rounded-xl border-red-200 text-red-600 hover:bg-red-50 min-h-[44px]"
                        >
                          Cancel
                        </button>
                      )}
                      {apt.status === 'completed' && (
                        <div className="flex flex-col items-end gap-2">
                          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 text-xs font-bold border border-emerald-200 dark:border-emerald-800">
                            <CheckCircle2 size={14} /> Completed
                          </span>
                          <button 
                            onClick={() => (window as any).setView(role === 'patient' ? 'patient-prescriptions' : 'doctor-prescriptions')}
                            className="flex items-center gap-2 text-[var(--color-primary)] font-bold text-sm hover:underline"
                          >
                            <FileText size={16} /> View Prescription
                          </button>
                        </div>
                      )}
                      <button 
                        className="p-3 bg-[var(--color-surface-subtle)] rounded-xl text-[var(--color-muted)] hover:text-[var(--color-primary)] transition-colors"
                        title="Chat with Patient"
                      >
                        <MessageCircle size={20} />
                      </button>
                    </div>
                  </div>

                  {role === 'patient' && apt.status === 'confirmed' && (
                    <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800">
                      <SecureTelecallPanel
                        appointment={{
                          id: apt.id,
                          status: apt.status,
                          date: apt.appointment_date,
                          time: apt.appointment_time,
                          doctorName: (apt as any).doctor_name || (apt as any).doctor?.name,
                          hospitalName: apt.hospital?.name,
                        }}
                        role="patient"
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
          <Pagination
            currentPage={aptPagination.currentPage}
            totalItems={aptPagination.totalItems}
            pageSize={aptPagination.pageSize}
            pageSizeOptions={[5, 10, 15, 25]}
            itemLabel="appointments"
            idPrefix="my-appointments"
            onPageChange={aptPagination.setPage}
            onPageSizeChange={aptPagination.setPageSize}
          />
        </div>
      )}

      {activeNavAppointment && (
        <AppointmentNavigationModal
          isOpen={!!activeNavAppointment}
          onClose={() => setActiveNavAppointment(null)}
          appointmentId={activeNavAppointment.id}
          patientId={activeNavAppointment.patient_id}
          doctorName={activeNavAppointment.patient?.full_name || 'Specialist'}
          hospitalName={activeNavAppointment.hospital?.name || 'Olmera Care Center'}
          hospitalId={activeNavAppointment.hospital_id}
          appointmentDate={activeNavAppointment.appointment_date}
          appointmentTime={activeNavAppointment.appointment_time}
          onCheckInCompleted={async (result) => {
            if (result.checkInStatus === 'checked_in' || result.checkInStatus === 'manual_override') {
              await updateDoc(doc(db, 'appointments', activeNavAppointment.id), { checked_in: true });
              setAppointments(prev => prev.map(a => a.id === activeNavAppointment.id ? { ...a, checked_in: true } : a));
            }
          }}
        />
      )}
    </div>
  );
}
