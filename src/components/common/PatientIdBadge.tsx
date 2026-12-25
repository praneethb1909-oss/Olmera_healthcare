import { useState } from 'react';
import { Copy, Check, UserCheck } from 'lucide-react';

interface PatientIdBadgeProps {
  patientId: string;
  label?: string;
  compact?: boolean;
  className?: string;
}

export function PatientIdBadge({
  patientId,
  label = 'Patient ID',
  compact = false,
  className = '',
}: PatientIdBadgeProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!patientId) return;
    try {
      await navigator.clipboard.writeText(patientId);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback for restricted clipboard contexts
      const textarea = document.createElement('textarea');
      textarea.value = patientId;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } finally {
        textarea.remove();
      }
    }
  };

  if (compact) {
    return (
      <span
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/20 backdrop-blur-md border border-white/15 text-xs font-mono text-[var(--color-mist)] ${className}`}
      >
        <span>
          {label}: <strong className="text-white tracking-wider">{patientId}</strong>
        </span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={`Copy ${label} ${patientId}`}
          title={copied ? 'Copied!' : `Copy ${label}`}
          className="p-1 rounded-md hover:bg-white/15 text-white transition-colors inline-flex items-center justify-center"
        >
          {copied ? <Check size={13} className="text-emerald-300" /> : <Copy size={13} />}
        </button>
      </span>
    );
  }

  return (
    <div
      className={`inline-flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-[var(--color-bg)] border border-[var(--color-line)] ${className}`}
    >
      <UserCheck size={16} aria-hidden="true" className="text-[var(--color-primary)] shrink-0" />
      <div className="leading-tight">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
          {label}
        </p>
        <p className="font-mono text-sm font-semibold text-[var(--color-ink)] tracking-wider">
          {patientId}
        </p>
      </div>
      <button
        type="button"
        onClick={handleCopy}
        aria-label={`Copy ${label} ${patientId}`}
        title={copied ? 'Copied!' : `Copy ${label}`}
        className={`ml-1 min-w-[38px] min-h-[38px] px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
          copied
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            : 'border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)] hover:border-[var(--color-primary)] hover:text-[var(--color-primary)]'
        }`}
      >
        {copied ? (
          <>
            <Check size={14} />
            <span>Copied</span>
          </>
        ) : (
          <>
            <Copy size={14} />
            <span>Copy</span>
          </>
        )}
      </button>
    </div>
  );
}
