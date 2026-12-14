import { useEffect, useState, useCallback } from 'react';
import { Building2, ChevronRight } from 'lucide-react';
import { masterAdminService, SpecialityCount } from '../services/admin/masterAdminService';

interface DepartmentListProps {
  onSelectDepartment: (departmentId: string) => void;
}

export function DepartmentList({ onSelectDepartment }: DepartmentListProps) {
  const [specialities, setSpecialities] = useState<SpecialityCount[]>([]);

  const syncFromMaster = useCallback(() => {
    setSpecialities(masterAdminService.getSpecialityCounts());
  }, []);

  useEffect(() => {
    syncFromMaster();
    return masterAdminService.subscribe(syncFromMaster);
  }, [syncFromMaster]);

  if (specialities.length === 0) {
    return (
      <div className="card p-12 text-center animate-fadeIn">
        <p className="text-sm text-[var(--color-muted)]">
          No active clinical specialities are currently available.
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 animate-fadeIn">
      {specialities.map((dept) => (
        <button
          key={dept.name}
          onClick={() => onSelectDepartment(dept.name)}
          className="card p-6 text-left group flex flex-col justify-between hover:border-[var(--color-primary)] min-h-[44px]"
        >
          <div>
            <div className="flex items-center justify-between mb-4">
              <div className="p-3 bg-[var(--color-primary-subtle)] text-[var(--color-primary)] rounded-2xl group-hover:bg-[var(--color-primary)] group-hover:text-white transition-colors duration-300">
                <Building2 size={24} />
              </div>
              <ChevronRight className="w-5 h-5 text-slate-300 group-hover:text-[var(--color-primary)] group-hover:translate-x-1 transition-all" />
            </div>
            <h3 className="text-xl font-bold text-[var(--color-ink)] mb-2 group-hover:text-[var(--color-primary)] transition-colors">
              {dept.label}
            </h3>
            <p className="text-[var(--color-muted)] text-sm leading-relaxed">
              {dept.count} active {dept.count === 1 ? 'specialist' : 'specialists'} verified in the Master Portal.
            </p>
          </div>
          <div className="mt-6 flex items-center text-xs font-bold text-[var(--color-primary)] uppercase tracking-wider opacity-0 group-hover:opacity-100 transition-opacity">
            Select Specialty
          </div>
        </button>
      ))}
    </div>
  );
}
