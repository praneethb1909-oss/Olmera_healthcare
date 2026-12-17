import React, { useState, useMemo, useEffect } from 'react';
import {
  X, Plus, Check, Search, TestTube2, Building2,
  AlertCircle, CheckCircle2, Clock, ArrowUpDown, Trash2
} from 'lucide-react';
import {
  partnerService,
  DiagnosticLabOption,
  DiagnosticRequisition,
} from '../../services/clinical/partnerService';

export interface LabPatientOption {
  id: string;
  full_name: string;
  phone?: string;
  email?: string;
}

interface OrderLabTestModalProps {
  isOpen: boolean;
  onClose: () => void;
  patients?: LabPatientOption[];
  loadingPatients?: boolean;
  lockedPatient?: LabPatientOption | null;
  appointmentId?: string;
  referringDoctorId: string;
  referringDoctorName: string;
  hospitalId?: string;
  hospitalName?: string;
  onSubmitted?: (requisition: DiagnosticRequisition) => void;
}

export const STANDARD_LAB_TESTS = [
  'Complete Blood Picture (CBC)',
  'HbA1c (Glycated Hemoglobin)',
  'Lipid Profile',
  'Fasting Blood Glucose',
  'Liver Function Test (LFT)',
  'Kidney Function Test (KFT / Creatinine)',
  'Thyroid Profile (T3, T4, TSH)',
  'Serum Electrolytes (Na, K, Cl)',
  'Urine Routine & Microscopy',
  'ECG 12-Lead',
  'Chest X-Ray PA',
  'Vitamin D & Vitamin B12',
];

export function OrderLabTestModal({
  isOpen,
  onClose,
  patients = [],
  loadingPatients = false,
  lockedPatient = null,
  appointmentId,
  referringDoctorId,
  referringDoctorName,
  hospitalId,
  hospitalName,
  onSubmitted,
}: OrderLabTestModalProps) {
  const [selectedPatientId, setSelectedPatientId] = useState<string>(lockedPatient?.id || '');
  const [patientSearch, setPatientSearch] = useState('');
  const [patientSortAsc, setPatientSortAsc] = useState(true);

  const [selectedTests, setSelectedTests] = useState<string[]>([]);
  const [customTestInput, setCustomTestInput] = useState('');
  const [duplicateError, setDuplicateError] = useState<string | null>(null);

  const [labSearchQuery, setLabSearchQuery] = useState('');
  const [selectedLab, setSelectedLab] = useState<DiagnosticLabOption | null>(null);

  const [urgency, setUrgency] = useState<'routine' | 'urgent' | 'stat'>('routine');
  const [instructions, setInstructions] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [orderedHistory, setOrderedHistory] = useState<DiagnosticRequisition[]>([]);

  useEffect(() => {
    if (isOpen) {
      setSelectedPatientId(lockedPatient?.id || '');
      setSelectedTests([]);
      setCustomTestInput('');
      setDuplicateError(null);
      setFormError(null);
      setUrgency('routine');
      setInstructions('');
      setLabSearchQuery('');
      const defaultLabs = partnerService.searchDiagnosticLabs('');
      setSelectedLab(defaultLabs[0] || null);
    }
  }, [isOpen, lockedPatient?.id]);

  const activePatientId = lockedPatient?.id || selectedPatientId;

  useEffect(() => {
    if (!isOpen) return;
    const syncHistory = () => {
      if (activePatientId) {
        setOrderedHistory(partnerService.getRequisitionsForPatient(activePatientId));
      } else {
        setOrderedHistory([]);
      }
    };
    syncHistory();
    return partnerService.subscribe(syncHistory);
  }, [isOpen, activePatientId]);

  const sortedFilteredPatients = useMemo(() => {
    const q = patientSearch.trim().toLowerCase();
    const list = patients.filter(p => {
      if (!q) return true;
      return (
        p.full_name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        (p.phone || '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) =>
      patientSortAsc
        ? a.full_name.localeCompare(b.full_name)
        : b.full_name.localeCompare(a.full_name)
    );
  }, [patients, patientSearch, patientSortAsc]);

  const matchingLabs = useMemo(
    () => partnerService.searchDiagnosticLabs(labSearchQuery),
    [labSearchQuery]
  );

  if (!isOpen) return null;

  const addTestName = (rawName: string) => {
    const trimmed = rawName.trim();
    if (!trimmed) return;
    const exists = selectedTests.some(t => t.toLowerCase() === trimmed.toLowerCase());
    if (exists) {
      setDuplicateError(`"${trimmed}" is already added to this lab order.`);
      return;
    }
    setDuplicateError(null);
    setFormError(null);
    setSelectedTests(prev => [...prev, trimmed]);
  };

  const toggleCatalogTest = (testName: string) => {
    const exists = selectedTests.some(t => t.toLowerCase() === testName.toLowerCase());
    setDuplicateError(null);
    setFormError(null);
    if (exists) {
      setSelectedTests(prev => prev.filter(t => t.toLowerCase() !== testName.toLowerCase()));
    } else {
      setSelectedTests(prev => [...prev, testName]);
    }
  };

  const handleBulkSelectPanel = () => {
    setDuplicateError(null);
    setFormError(null);
    const panel = [
      'Complete Blood Picture (CBC)',
      'HbA1c (Glycated Hemoglobin)',
      'Lipid Profile',
      'Fasting Blood Glucose',
    ];
    const next = [...selectedTests];
    for (const t of panel) {
      if (!next.some(x => x.toLowerCase() === t.toLowerCase())) {
        next.push(t);
      }
    }
    setSelectedTests(next);
  };

  const handleAddCustomTest = () => {
    if (!customTestInput.trim()) return;
    addTestName(customTestInput);
    setCustomTestInput('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePatientId) {
      setFormError('Please select a patient before submitting.');
      return;
    }
    if (selectedTests.length === 0) {
      setFormError('Select or add at least one diagnostic test.');
      return;
    }
    if (!selectedLab) {
      setFormError('Please search and assign an accredited diagnostic lab facility.');
      return;
    }

    const patientObj =
      lockedPatient || patients.find(p => p.id === activePatientId) || { id: activePatientId, full_name: 'Patient' };

    const created = partnerService.createRequisition({
      patientId: activePatientId,
      patientName: patientObj.full_name,
      referringDoctorId,
      referringDoctorName,
      hospitalId,
      hospitalName,
      assignedLabId: selectedLab.id,
      assignedLabName: selectedLab.name,
      assignedLabLocation: selectedLab.location,
      appointmentId,
      testNames: selectedTests,
      doctorInstructions: instructions.trim() || undefined,
      urgency,
    });

    setOrderedHistory(partnerService.getRequisitionsForPatient(activePatientId));
    onSubmitted?.(created);
  };

  return (
    <div
      className="fixed inset-0 bg-slate-900/65 backdrop-blur-sm z-50 flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="order-lab-modal-title"
    >
      <div className="bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl shadow-2xl w-full max-w-3xl max-h-[92vh] overflow-y-auto p-5 sm:p-6 space-y-5">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--color-line)] pb-3">
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-[var(--color-mist)] text-[var(--color-primary)] flex items-center justify-center">
              <TestTube2 size={18} />
            </span>
            <div>
              <h3 id="order-lab-modal-title" className="font-display text-xl font-semibold text-[var(--color-ink)]">
                Order Laboratory Tests
              </h3>
              <p className="text-[11px] text-[var(--color-muted)]">
                Select multiple tests, assign an accredited lab, and review ordered history.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close lab ordering modal"
            className="p-2 rounded-xl text-[var(--color-muted)] hover:text-[var(--color-ink)] min-h-[44px] min-w-[44px] flex items-center justify-center"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          {/* 1. Patient Selection */}
          {lockedPatient ? (
            <div className="p-3.5 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] flex items-center justify-between">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-muted)]">Patient</span>
                <p className="text-sm font-semibold text-[var(--color-ink)]">{lockedPatient.full_name}</p>
              </div>
              <span className="text-[10px] font-mono text-[var(--color-muted)]">ID: {lockedPatient.id}</span>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="lab-patient-select" className="text-xs font-semibold text-[var(--color-ink)]">
                  Patient * ({sortedFilteredPatients.length} available)
                </label>
                <div className="flex items-center gap-2">
                  <div className="relative">
                    <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" />
                    <input
                      type="text"
                      value={patientSearch}
                      onChange={e => setPatientSearch(e.target.value)}
                      placeholder="Filter patients..."
                      className="pl-7 pr-2.5 py-1 text-xs rounded-lg border border-[var(--color-line)] bg-[var(--color-bg)] text-[var(--color-ink)]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setPatientSortAsc(prev => !prev)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-[var(--color-ink)]"
                  >
                    <ArrowUpDown size={12} /> {patientSortAsc ? 'A–Z' : 'Z–A'}
                  </button>
                </div>
              </div>

              <select
                id="lab-patient-select"
                data-testid="lab-patient-select"
                required
                value={selectedPatientId}
                onChange={e => setSelectedPatientId(e.target.value)}
                className="input-field w-full min-h-[44px]"
                disabled={loadingPatients}
              >
                <option value="">
                  {loadingPatients
                    ? 'Loading patient records...'
                    : sortedFilteredPatients.length === 0
                      ? 'No matching patients found'
                      : 'Select Patient...'}
                </option>
                {sortedFilteredPatients.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.full_name}{p.phone ? ` (${p.phone})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* 2. Multiple Test Selection */}
          <div className="space-y-3 p-4 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-[var(--color-ink)]">
                Select Diagnostic Tests ({selectedTests.length} selected)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="lab-bulk-panel-btn"
                  onClick={handleBulkSelectPanel}
                  className="text-[11px] font-semibold text-[var(--color-primary)] hover:underline px-2 py-1"
                >
                  + Bulk Add Routine Panel
                </button>
                {selectedTests.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedTests([])}
                    className="text-[11px] font-semibold text-rose-600 hover:underline px-2 py-1"
                  >
                    Clear All
                  </button>
                )}
              </div>
            </div>

            {/* Catalog Checkboxes */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto pr-1">
              {STANDARD_LAB_TESTS.map(test => {
                const checked = selectedTests.some(t => t.toLowerCase() === test.toLowerCase());
                return (
                  <label
                    key={test}
                    className={`flex items-center gap-2 p-2 rounded-xl border text-xs cursor-pointer transition-colors ${
                      checked
                        ? 'bg-[var(--color-primary)]/10 border-[var(--color-primary)] text-[var(--color-ink)] font-medium'
                        : 'bg-[var(--color-surface)] border-[var(--color-line)] text-[var(--color-muted)] hover:border-[var(--color-primary)]/50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleCatalogTest(test)}
                      className="rounded text-[var(--color-primary)] focus:ring-[var(--color-primary)]"
                    />
                    <span className="truncate">{test}</span>
                  </label>
                );
              })}
            </div>

            {/* Custom Test Input */}
            <div className="flex gap-2 pt-1">
              <input
                type="text"
                data-testid="lab-custom-test-input"
                value={customTestInput}
                onChange={e => {
                  setCustomTestInput(e.target.value);
                  setDuplicateError(null);
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddCustomTest();
                  }
                }}
                placeholder="Add another test (e.g., Serum Ferritin, CRP)..."
                className="input-field flex-1 text-xs"
              />
              <button
                type="button"
                data-testid="lab-add-custom-test-btn"
                onClick={handleAddCustomTest}
                className="px-4 py-2 rounded-xl bg-[var(--color-primary)] text-white text-xs font-semibold flex items-center gap-1 min-h-[40px]"
              >
                <Plus size={14} /> Add
              </button>
            </div>

            {duplicateError && (
              <p className="text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1 font-medium">
                <AlertCircle size={13} /> {duplicateError}
              </p>
            )}

            {/* Selected Tests Chips */}
            {selectedTests.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1" data-testid="selected-lab-tests-list">
                {selectedTests.map(test => (
                  <span
                    key={test}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[var(--color-primary)] text-white"
                  >
                    <span>{test}</span>
                    <button
                      type="button"
                      onClick={() => toggleCatalogTest(test)}
                      aria-label={`Remove ${test}`}
                      className="hover:opacity-75 p-0.5"
                    >
                      <Trash2 size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* 3. Lab Search & Facility Assignment */}
          <div className="space-y-2.5 p-4 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)]">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="lab-facility-search" className="text-xs font-bold text-[var(--color-ink)] flex items-center gap-1.5">
                <Building2 size={14} className="text-[var(--color-primary)]" /> Search & Assign Diagnostic Lab *
              </label>
              {selectedLab && (
                <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                  <CheckCircle2 size={12} /> Assigned: {selectedLab.name}
                </span>
              )}
            </div>

            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" />
              <input
                id="lab-facility-search"
                data-testid="lab-facility-search"
                type="text"
                value={labSearchQuery}
                onChange={e => setLabSearchQuery(e.target.value)}
                placeholder="Search lab by name, ID (e.g. lab-center-vijaya), or location..."
                className="input-field w-full pl-9 text-xs"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 max-h-36 overflow-y-auto">
              {matchingLabs.map(lab => {
                const isSelected = selectedLab?.id === lab.id;
                return (
                  <button
                    key={lab.id}
                    type="button"
                    data-testid="lab-facility-option"
                    onClick={() => setSelectedLab(lab)}
                    className={`p-2.5 rounded-xl border text-left transition-all ${
                      isSelected
                        ? 'bg-[var(--color-primary)]/10 border-[var(--color-primary)] ring-1 ring-[var(--color-primary)]'
                        : 'bg-[var(--color-surface)] border-[var(--color-line)] hover:border-[var(--color-primary)]/60'
                    }`}
                  >
                    <p className="text-xs font-semibold text-[var(--color-ink)] truncate">{lab.name}</p>
                    <p className="text-[10px] text-[var(--color-muted)] truncate">{lab.location}</p>
                    <p className="text-[10px] font-mono text-[var(--color-muted)] mt-0.5">{lab.id}</p>
                  </button>
                );
              })}
              {matchingLabs.length === 0 && (
                <p className="col-span-3 text-xs text-[var(--color-muted)] py-2 text-center">
                  No diagnostic labs match "{labSearchQuery}".
                </p>
              )}
            </div>
          </div>

          {/* 4. Urgency & Instructions */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold text-[var(--color-ink)] block mb-1">Urgency</label>
              <select
                value={urgency}
                onChange={e => setUrgency(e.target.value as 'routine' | 'urgent' | 'stat')}
                className="input-field w-full min-h-[44px]"
              >
                <option value="routine">Routine</option>
                <option value="urgent">Urgent</option>
                <option value="stat">STAT (Immediate)</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-semibold text-[var(--color-ink)] block mb-1">Doctor Instructions</label>
              <input
                type="text"
                value={instructions}
                onChange={e => setInstructions(e.target.value)}
                placeholder="e.g., 12-hour fasting sample required"
                className="input-field w-full min-h-[44px]"
              />
            </div>
          </div>

          {formError && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-700 dark:text-rose-400 text-xs font-medium flex items-center gap-2">
              <AlertCircle size={14} /> {formError}
            </div>
          )}

          {/* Submit */}
          <div className="flex gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="btn-outline flex-1 py-2.5 text-xs font-semibold min-h-[44px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="submit-lab-order-btn"
              className="btn-primary flex-1 py-2.5 text-xs font-semibold min-h-[44px] flex items-center justify-center gap-1.5"
            >
              <Check size={15} /> Send {selectedTests.length > 0 ? `${selectedTests.length} ` : ''}Test{selectedTests.length === 1 ? '' : 's'} to Lab
            </button>
          </div>
        </form>

        {/* 5. Ordered Tests Display for Active Patient */}
        {activePatientId && (
          <div className="pt-4 border-t border-[var(--color-line)] space-y-2.5" data-testid="ordered-tests-history">
            <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--color-ink)] flex items-center gap-1.5">
              <Clock size={14} className="text-[var(--color-primary)]" />
              Ordered Tests for Patient ({orderedHistory.length})
            </h4>
            {orderedHistory.length === 0 ? (
              <p className="text-xs text-[var(--color-muted)] italic">
                No laboratory tests ordered for this patient yet.
              </p>
            ) : (
              <div className="space-y-2 max-h-44 overflow-y-auto pr-1">
                {orderedHistory.map(req => (
                  <div
                    key={req.id}
                    className="p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-xs space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[10px] text-[var(--color-muted)]">
                        #{req.id} • {new Date(req.orderedAt || req.createdAt).toLocaleString()}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-[var(--color-primary)]/10 text-[var(--color-primary)]">
                        {req.status.replace(/_/g, ' ')} • {req.urgency || 'routine'}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {(req.testNames && req.testNames.length > 0 ? req.testNames : [req.testName]).map((t, i) => (
                        <span
                          key={i}
                          className="px-2 py-0.5 rounded-md bg-[var(--color-surface)] border border-[var(--color-line)] text-[11px] font-medium text-[var(--color-ink)]"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                    {req.assignedLabName && (
                      <p className="text-[11px] text-[var(--color-muted)]">
                        Assigned Lab: <strong className="text-[var(--color-ink)]">{req.assignedLabName}</strong>
                        {req.assignedLabLocation ? ` (${req.assignedLabLocation})` : ''}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
