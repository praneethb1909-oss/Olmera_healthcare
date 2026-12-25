import React, { useState, useEffect, useCallback } from 'react';
import {
  Search,
  Calendar,
  ChevronRight,
  Award,
  MapPin,
  Clock,
  ShieldCheck,
  Video,
  Building2,
  ArrowLeft,
  UserCheck,
} from 'lucide-react';
import { masterAdminService, MasterDoctorRecord, SpecialityCount } from '../services/admin/masterAdminService';
import { Pagination } from './common/Pagination';
import { usePagination } from '../hooks/usePagination';

interface FindDoctorPageProps {
  initialSpecialty?: string;
  onBack?: () => void;
  onSelectDoctor?: (doctorId: string) => void;
}

function getInitials(name: string): string {
  const cleaned = (name || '').replace(/^Dr\.?\s*/i, '').trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'DR';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function FindDoctorPage({ initialSpecialty, onBack, onSelectDoctor }: FindDoctorPageProps = {}) {
  const [doctors, setDoctors] = useState<MasterDoctorRecord[]>([]);
  const [specialityCounts, setSpecialityCounts] = useState<SpecialityCount[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedSpecialty, setSelectedSpecialty] = useState(initialSpecialty || 'All Specialties');
  const [selectedHospital, setSelectedHospital] = useState('All Facilities');

  useEffect(() => {
    if (initialSpecialty) {
      setSelectedSpecialty(initialSpecialty);
    }
  }, [initialSpecialty]);

  const syncFromMaster = useCallback(() => {
    setDoctors(masterAdminService.getActiveDoctors());
    setSpecialityCounts(masterAdminService.getSpecialityCounts());
  }, []);

  useEffect(() => {
    syncFromMaster();
    return masterAdminService.subscribe(syncFromMaster);
  }, [syncFromMaster]);

  const hospitalNames = Array.from(
    new Set(doctors.map((d) => d.hospitalName).filter(Boolean))
  ).sort();

  const filteredDoctors = doctors.filter((d) => {
    const q = searchTerm.trim().toLowerCase();
    const matchesSearch =
      !q ||
      d.fullName.toLowerCase().includes(q) ||
      (d.specialization || '').toLowerCase().includes(q) ||
      (d.department || '').toLowerCase().includes(q) ||
      (d.hospitalName || '').toLowerCase().includes(q) ||
      (d.qualification || '').toLowerCase().includes(q);
    const matchesSpecialty =
      selectedSpecialty === 'All Specialties' ||
      (d.specialization || d.department || '').toLowerCase() === selectedSpecialty.toLowerCase();
    const matchesHospital =
      selectedHospital === 'All Facilities' ||
      (d.hospitalName || '').toLowerCase() === selectedHospital.toLowerCase();
    return matchesSearch && matchesSpecialty && matchesHospital;
  });

  const doctorPagination = usePagination(
    filteredDoctors,
    6,
    `${searchTerm}|${selectedSpecialty}|${selectedHospital}`
  );

  return (
    <section
      aria-label="Find a Specialist"
      className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-8 animate-fadeIn font-ui text-[var(--color-ink)]"
    >
      {/* Top Navigation & Header */}
      <header className="space-y-6">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--color-muted)] hover:text-[var(--color-primary)] transition-colors px-3.5 py-2 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] min-h-[44px]"
          >
            <ArrowLeft size={14} />
            <span>Back to Homepage</span>
          </button>
        )}

        <div className="rounded-3xl bg-[var(--color-surface)] border border-[var(--color-line)] p-6 sm:p-8 space-y-6 shadow-sm">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-2 max-w-2xl">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--color-primary-subtle)] text-[var(--color-primary)] text-[11px] font-semibold uppercase tracking-wider">
                <ShieldCheck size={13} />
                <span>Verified Clinical Directory</span>
              </div>
              <h1 className="font-display text-3xl sm:text-4xl font-semibold text-[var(--color-ink)] tracking-tight">
                Find a Specialist
              </h1>
              <p className="text-sm text-[var(--color-muted)] leading-relaxed">
                Consult directly with Olmera’s verified senior physicians across Cardiology and Internal Medicine, in person or via secure tele-consultation.
              </p>
            </div>

            <div className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-xs font-semibold text-[var(--color-ink)] self-start md:self-auto shrink-0">
              <UserCheck size={15} className="text-[var(--color-primary)]" />
              <span>
                {doctors.length} Active {doctors.length === 1 ? 'Specialist' : 'Specialists'}
              </span>
            </div>
          </div>

          {/* Search & Facility Controls */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-2 border-t border-[var(--color-line)]/70">
            <div className="md:col-span-6 relative">
              <Search
                size={17}
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)] pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search by specialist name, department, or qualification..."
                aria-label="Search specialists by name, department, or qualification"
                className="w-full pl-10 pr-4 py-3 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-sm text-[var(--color-ink)] placeholder:text-[var(--color-muted)] focus:outline-none focus:border-[var(--color-primary)] min-h-[44px]"
              />
            </div>

            <div className="md:col-span-3">
              <select
                value={selectedSpecialty}
                onChange={(e) => setSelectedSpecialty(e.target.value)}
                aria-label="Filter specialists by department"
                className="w-full px-3.5 py-3 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-sm font-medium text-[var(--color-ink)] focus:outline-none focus:border-[var(--color-primary)] min-h-[44px]"
              >
                <option value="All Specialties">All Departments ({doctors.length})</option>
                {initialSpecialty &&
                  !specialityCounts.some(
                    (s) => s.name.toLowerCase() === initialSpecialty.toLowerCase()
                  ) && <option value={initialSpecialty}>{initialSpecialty} (0)</option>}
                {specialityCounts.map((s) => (
                  <option key={s.name} value={s.name}>
                    {s.name} ({s.count})
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-3">
              <select
                value={selectedHospital}
                onChange={(e) => setSelectedHospital(e.target.value)}
                aria-label="Filter specialists by hospital facility"
                className="w-full px-3.5 py-3 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-sm font-medium text-[var(--color-ink)] focus:outline-none focus:border-[var(--color-primary)] min-h-[44px]"
              >
                <option value="All Facilities">All Network Facilities</option>
                {hospitalNames.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Department Filter Pills */}
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Department quick filters">
            <button
              type="button"
              onClick={() => setSelectedSpecialty('All Specialties')}
              aria-pressed={selectedSpecialty === 'All Specialties'}
              className={`px-4 py-2 rounded-full text-xs font-semibold border transition-colors min-h-[44px] ${selectedSpecialty === 'All Specialties'
                  ? 'bg-[var(--color-primary)] text-white border-[var(--color-primary)]'
                  : 'bg-[var(--color-surface-subtle)] text-[var(--color-ink)] border-[var(--color-line)] hover:border-[var(--color-primary)]'
                }`}
            >
              All ({doctors.length})
            </button>
            {specialityCounts.map((s) => {
              const active = selectedSpecialty.toLowerCase() === s.name.toLowerCase();
              return (
                <button
                  key={s.name}
                  type="button"
                  onClick={() => setSelectedSpecialty(s.name)}
                  aria-pressed={active}
                  className={`px-4 py-2 rounded-full text-xs font-semibold border transition-colors min-h-[44px] ${active
                      ? 'bg-[var(--color-primary)] text-white border-[var(--color-primary)]'
                      : 'bg-[var(--color-surface-subtle)] text-[var(--color-ink)] border-[var(--color-line)] hover:border-[var(--color-primary)]'
                    }`}
                >
                  {s.name} ({s.count})
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Specialist Cards Grid */}
      {filteredDoctors.length === 0 ? (
        <div className="rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-12 text-center space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] flex items-center justify-center mx-auto text-[var(--color-muted)]">
            <Search size={24} />
          </div>
          <div className="space-y-1">
            <h2 className="font-display text-xl font-semibold text-[var(--color-ink)]">
              No Specialists Found
            </h2>
            <p className="text-sm text-[var(--color-muted)]">
              No verified specialists match the selected department or search criteria.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setSearchTerm('');
              setSelectedSpecialty('All Specialties');
              setSelectedHospital('All Facilities');
            }}
            className="btn-outline px-5 py-2.5 rounded-xl text-xs font-semibold min-h-[44px]"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {doctorPagination.items.map((doctor) => {
            const daysText =
              doctor.available_days && doctor.available_days.length > 0
                ? doctor.available_days.length >= 6
                  ? 'Mon – Sat'
                  : doctor.available_days.join(', ')
                : 'Mon – Sat';
            const hoursText = `${doctor.available_hours_start || '09:00'} – ${doctor.available_hours_end || '17:00'}`;

            return (
              <article
                key={doctor.id}
                className="rounded-3xl border border-[var(--color-line)] bg-[var(--color-surface)] p-6 sm:p-7 flex flex-col justify-between gap-6 shadow-sm hover:border-[var(--color-primary)] transition-all duration-200"
              >
                <div className="space-y-5">
                  {/* Profile Top Row */}
                  <div className="flex items-start gap-4">
                    <div
                      aria-hidden="true"
                      className="w-16 h-16 rounded-2xl bg-[var(--color-primary-subtle)] border border-[var(--color-primary)]/20 flex items-center justify-center text-[var(--color-primary)] font-display text-xl font-semibold shrink-0"
                    >
                      {getInitials(doctor.fullName)}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded-full bg-[var(--color-primary-subtle)] text-[var(--color-primary)] text-[10px] font-bold uppercase tracking-wider">
                          {doctor.hierarchyRole === 'senior_consultant' ? 'Senior Consultant' : 'Resident'}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                          <ShieldCheck size={12} /> Verified
                        </span>
                      </div>

                      <h2 className="font-display text-2xl font-semibold text-[var(--color-ink)] leading-snug">
                        {doctor.fullName}
                      </h2>
                      <p className="text-xs font-bold uppercase tracking-wider text-[var(--color-primary)]">
                        {doctor.specialization || doctor.department}
                      </p>
                    </div>
                  </div>

                  {/* Metadata Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-4 border-t border-[var(--color-line)]/70 text-xs">
                    <div className="flex items-start gap-2.5 text-[var(--color-muted)]">
                      <Award size={15} className="text-[var(--color-primary)] shrink-0 mt-0.5" />
                      <div>
                        <p className="font-semibold text-[var(--color-ink)]">{doctor.experienceYears} years experience</p>
                        <p className="text-[11px]">{doctor.qualification}</p>
                      </div>
                    </div>

                    <div className="flex items-start gap-2.5 text-[var(--color-muted)]">
                      <Building2 size={15} className="text-[var(--color-primary)] shrink-0 mt-0.5" />
                      <div>
                        <p className="font-semibold text-[var(--color-ink)]">{doctor.hospitalName}</p>
                        <p className="text-[11px] flex items-center gap-1">
                          <MapPin size={10} /> Network Hospital
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Availability & Modes */}
                  <div className="rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2 text-[var(--color-ink)] font-medium">
                      <Calendar size={14} className="text-[var(--color-primary)] shrink-0" />
                      <span>{daysText}</span>
                      <span className="text-[var(--color-muted)]">•</span>
                      <Clock size={14} className="text-[var(--color-primary)] shrink-0" />
                      <span>{hoursText}</span>
                    </div>
                    <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--color-muted)]">
                      <Video size={13} className="text-[var(--color-primary)]" />
                      <span>In-person &amp; Telehealth</span>
                    </div>
                  </div>
                </div>

                {/* Primary CTA */}
                <button
                  type="button"
                  onClick={() =>
                    onSelectDoctor
                      ? onSelectDoctor(doctor.id)
                      : (window as any).goToBooking?.(doctor.id)
                  }
                  aria-label={`Book consultation with ${doctor.fullName}`}
                  className="btn-primary w-full py-3 px-5 rounded-2xl text-sm font-semibold inline-flex items-center justify-center gap-2 min-h-[44px] group"
                >
                  <span>Book Consultation</span>
                  <ChevronRight size={16} className="group-hover:translate-x-0.5 transition-transform" />
                </button>
              </article>
            );
          })}
          <div className="md:col-span-2">
            <Pagination
              currentPage={doctorPagination.currentPage}
              totalItems={doctorPagination.totalItems}
              pageSize={doctorPagination.pageSize}
              pageSizeOptions={[6, 12, 18, 24]}
              itemLabel="specialists"
              idPrefix="find-doctor"
              onPageChange={doctorPagination.setPage}
              onPageSizeChange={doctorPagination.setPageSize}
            />
          </div>
        </div>
      )}
    </section>
  );
}
