import React from 'react';
import { Phone } from 'lucide-react';

interface IndianPhoneInputProps {
  id?: string;
  value: string;
  onChange: (e164Value: string) => void;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  inputClassName?: string;
  autoComplete?: string;
}

/**
 * Extracts up to 10 local Indian mobile digits from user input or +91-prefixed E.164 values.
 */
export function extractIndianMobileDigits(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (trimmed.startsWith('+91')) {
    return trimmed.slice(3).replace(/\D/g, '').slice(0, 10);
  }
  const digits = trimmed.replace(/\D/g, '');
  if (digits.startsWith('91') && digits.length > 10) {
    return digits.slice(2, 12);
  }
  return digits.slice(0, 10);
}

/**
 * Formats local digits into canonical +91 E.164 format (or '' when empty).
 */
export function toIndianE164(raw: string): string {
  const local = extractIndianMobileDigits(raw);
  return local ? `+91${local}` : '';
}

export function IndianPhoneInput({
  id,
  value,
  onChange,
  placeholder = '98765 43210',
  required = false,
  disabled = false,
  className = '',
  inputClassName = '',
  autoComplete = 'tel-national',
}: IndianPhoneInputProps) {
  const localDigits = extractIndianMobileDigits(value);

  return (
    <div
      className={`flex items-center rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] dark:bg-slate-800 overflow-hidden focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-[var(--color-primary)] ${className}`}
    >
      <span
        className="inline-flex items-center gap-1.5 px-3 py-2.5 bg-[var(--color-surface-subtle)] dark:bg-slate-900 border-r border-[var(--color-line)] text-xs font-bold text-[var(--color-ink)] dark:text-slate-100 select-none shrink-0"
        aria-label="India country code +91"
      >
        <Phone size={13} className="text-[var(--color-primary)] shrink-0" />
        <span>+91</span>
      </span>
      <input
        id={id}
        type="tel"
        inputMode="numeric"
        maxLength={10}
        value={localDigits}
        onChange={e => {
          const next = toIndianE164(e.target.value);
          onChange(next);
        }}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        autoComplete={autoComplete}
        className={`flex-1 min-w-0 px-3 py-2.5 bg-transparent text-sm text-[var(--color-ink)] dark:text-white placeholder:text-[var(--color-muted)] outline-none ${inputClassName}`}
      />
    </div>
  );
}
