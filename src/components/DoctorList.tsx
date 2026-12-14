import { useEffect, useState, useCallback } from 'react';
import { User, Mail, Phone, Building2, ArrowLeft, ChevronRight, Lock } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { maskEmail, maskPhone } from '../utils/masking';
import { masterAdminService, MasterDoctorRecord } from '../services/admin/masterAdminService';

interface DoctorListProps {
  departmentId: string;
  hospitalId?: string;
  onSelectDoctor: (doctorId: string) => void;
  onBack: () => void;
}

export function DoctorList({ departmentId, hospitalId, onSelectDoctor, onBack }: DoctorListProps) {
  const [doctors, setDoctors] = useState<MasterDoctorRecord[]>([]);
  const { user } = useAuth();

  const departmentName = departmentId || 'Specialty';

  const loadDoctors = useCallback(() => {
    const active = masterAdminService.getActiveDoctors();
    const targetSpec = (departmentId || '').trim().toLowerCase();
    const specMatches = targetSpec
      ? active.filter(
          (d) =>
            (d.specialization || '').trim().toLowerCase() === targetSpec ||
            (d.department || '').trim().toLowerCase() === targetSpec
        )
      : active;

    let filtered = specMatches;
    if (hospitalId) {
      const hospitals = masterAdminService.getHospitals();
      const matchedHospital = hospitals.find((h) => h.id === hospitalId || h.name.toLowerCase() === hospitalId.toLowerCase());
      const hospName = (matchedHospital?.name || hospitalId).trim().toLowerCase();
      const hospFiltered = specMatches.filter(
        (d) => (d.hospitalName || '').trim().toLowerCase() === hospName
      );
      if (hospFiltered.length > 0) {
        filtered = hospFiltered;
      }
    }

    filtered.sort((a, b) => a.fullName.localeCompare(b.fullName));
    setDoctors(filtered);
  }, [departmentId, hospitalId]);

  useEffect(() => {
    loadDoctors();
    return masterAdminService.subscribe(loadDoctors);
  }, [loadDoctors]);

  return (
    <div className="animate-fadeIn">
      <button
        onClick={onBack}
        className="flex items-center gap-2 text-slate-500 hover:text-blue-600 mb-8 font-medium transition-colors group"
      >
        <ArrowLeft className="w-4 h-4 group-hover:-translate-x-1 transition-transform" />
        Back to Departments
      </button>

      <div className="mb-8">
        <h2 className="text-3xl font-bold text-slate-900 mb-2">{departmentName} Specialists</h2>
        <p className="text-slate-500">Choose a specialist to book your consultation.</p>
      </div>

      {doctors.length === 0 ? (
        <div className="card p-12 text-center max-w-2xl mx-auto">
          <div className="bg-slate-50 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
            <User className="text-slate-300 w-8 h-8" />
          </div>
          <p className="text-slate-500 font-medium">No doctors are currently available in this department.</p>
          <button onClick={onBack} className="mt-4 text-blue-600 font-semibold hover:underline">Try another department</button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {doctors.map((doctor) => (
            <div
              key={doctor.id}
              className="card p-6 hover:border-blue-200 group transition-all duration-300"
            >
              <div className="flex items-start gap-5 mb-6">
                <div className="w-16 h-16 bg-[var(--color-primary-subtle)] rounded-2xl flex items-center justify-center text-[var(--color-primary)] group-hover:bg-[var(--color-primary)] group-hover:text-white transition-colors duration-300 shadow-sm">
                  <User size={32} />
                </div>
                <div className="flex-1">
                  <h3 className="text-xl font-bold text-slate-900 mb-1 group-hover:text-[var(--color-primary)] transition-colors">{doctor.fullName}</h3>
                  <div className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-[var(--color-primary-subtle)] text-[var(--color-primary)] uppercase tracking-wider">
                    {doctor.specialization || 'General Specialist'}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 mb-8">
                <div className="flex items-center gap-3 text-sm text-slate-500">
                  <div className="w-8 h-8 rounded-lg bg-slate-50 flex items-center justify-center text-slate-400">
                    <Mail size={14} />
                  </div>
                  <span className="truncate">
                    {user ? maskEmail(doctor.email) : 'Sign in to contact'}
                  </span>
                </div>
                <div className="flex items-center gap-3 text-sm text-slate-500">
                  <div className="w-8 h-8 rounded-lg bg-slate-50 flex items-center justify-center text-slate-400">
                    {user ? <Phone size={14} /> : <Lock size={14} />}
                  </div>
                  <span>
                    {user ? maskPhone(doctor.phone) : 'Sign in for phone'}
                  </span>
                </div>
                <div className="col-span-2 flex items-center gap-3 text-sm text-slate-500">
                  <div className="w-8 h-8 rounded-lg bg-slate-50 flex items-center justify-center text-slate-400">
                    <Building2 size={14} />
                  </div>
                  <span>{doctor.hospitalName} • {doctor.qualification}</span>
                </div>
              </div>

              <button
                onClick={() => onSelectDoctor(doctor.id)}
                className="w-full btn-primary flex items-center justify-center gap-2 group/btn min-h-[44px]"
              >
                <span>Book Appointment</span>
                <ChevronRight size={18} className="group-hover/btn:translate-x-1 transition-transform" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
