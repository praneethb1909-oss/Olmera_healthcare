/**
 * Olmera Healthcare - Accessible Doctor Clinical Summary Review Panel
 *
 * Displays only the structured model output under the exact prompt headings
 * with source brackets visible, plus the mandatory verification footer and
 * Approve and save / Discard / Regenerate actions.
 */

import { useEffect, useRef } from 'react';
import { X, RefreshCw, CheckCircle2, Trash2, AlertCircle } from 'lucide-react';
import { MedicareWaveLoader } from '../common/MedicareWaveLoader';

const REQUIRED_FOOTER =
  'AI-assisted summary. Verify against source records. Doctor to review and approve.';

interface ClinicalSummaryPanelProps {
  patientName: string;
  summary: string | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  savedConfirmation: boolean;
  onApproveAndSave: () => void;
  onDiscard: () => void;
  onRegenerate: () => void;
  onClose: () => void;
}

export function ClinicalSummaryPanel({
  patientName,
  summary,
  loading,
  saving,
  error,
  savedConfirmation,
  onApproveAndSave,
  onDiscard,
  onRegenerate,
  onClose,
}: ClinicalSummaryPanelProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeButtonRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="clinical-summary-title"
    >
      <div className="bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="p-5 bg-[var(--color-primary)] text-white flex items-center justify-between gap-4">
          <div>
            <h2 id="clinical-summary-title" className="font-display text-lg font-semibold text-white">
              Clinical Record Summary — {patientName}
            </h2>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close clinical summary panel"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-white/90 hover:bg-white/15 focus-visible:outline-white"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 p-5 sm:p-6 overflow-y-auto space-y-4">
          <div aria-live="polite" className="sr-only">
            {loading
              ? 'Generating clinical record summary...'
              : error
              ? `Error: ${error}`
              : savedConfirmation
              ? 'Clinical summary approved and saved to patient record.'
              : summary
              ? 'Clinical summary ready for doctor review.'
              : ''}
          </div>

          {loading && (
            <div className="py-10">
              <MedicareWaveLoader
                variant="inline"
                text="Summarizing patient records..."
                subtitle="Checking intake, visits, prescriptions, allergies, reports, and vitals"
              />
            </div>
          )}

          {!loading && error && (
            <div
              role="alert"
              className="p-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-800 dark:text-red-200 flex items-start gap-3 text-sm"
            >
              <AlertCircle size={18} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {!loading && savedConfirmation && (
            <div
              role="status"
              className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-emerald-900 dark:text-emerald-200 flex items-center gap-2.5 text-sm font-medium"
            >
              <CheckCircle2 size={18} className="shrink-0" />
              <span>Summary approved and saved to doctor-only clinical records.</span>
            </div>
          )}

          {!loading && summary && (
            <div className="p-4 sm:p-5 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-[var(--color-ink)] text-sm leading-relaxed whitespace-pre-wrap font-ui">
              {summary}
            </div>
          )}
        </div>

        {/* Mandatory Footer & Actions */}
        <div className="p-4 sm:p-5 border-t border-[var(--color-line)] bg-[var(--color-surface)] space-y-4">
          <p className="text-xs font-medium text-[var(--color-muted)]">
            {REQUIRED_FOOTER}
          </p>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onDiscard}
              disabled={loading || saving}
              className="min-h-[44px] px-4 py-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <Trash2 size={16} />
              <span>Discard</span>
            </button>

            <button
              type="button"
              onClick={onRegenerate}
              disabled={loading || saving}
              className="min-h-[44px] px-4 py-2.5 rounded-xl border border-[var(--color-primary)] text-[var(--color-primary)] bg-transparent hover:bg-[var(--color-primary)]/10 text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <RefreshCw size={16} />
              <span>Regenerate</span>
            </button>

            <button
              type="button"
              onClick={onApproveAndSave}
              disabled={loading || saving || !summary || Boolean(error) || savedConfirmation}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[var(--color-primary)] text-white hover:opacity-95 text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <CheckCircle2 size={16} />
              <span>{saving ? 'Saving...' : 'Approve and save'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
