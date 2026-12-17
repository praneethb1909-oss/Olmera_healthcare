import React, { useState, useEffect } from 'react';
import { Phone, ShieldCheck, CheckCircle2, AlertCircle, RefreshCw, Lock } from 'lucide-react';
import {
  sendDoctorPhoneOtp,
  validateMobileNumberFormat,
  verifyDoctorPhoneOtp,
} from '../../services/telecalling/telecallingClient';
import { IndianPhoneInput } from '../common/IndianPhoneInput';

interface DoctorPhoneVerificationModalProps {
  isOpen: boolean;
  isReverification?: boolean;
  existingMaskedPhone?: string | null;
  onVerified: (maskedPhone: string) => void;
  onClose?: () => void;
  mandatory?: boolean;
}

export function DoctorPhoneVerificationModal({
  isOpen,
  isReverification = false,
  existingMaskedPhone,
  onVerified,
  onClose,
  mandatory = true,
}: DoctorPhoneVerificationModalProps) {
  const [step, setStep] = useState<'phone' | 'otp' | 'done'>('phone');
  const [mobileInput, setMobileInput] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [maskedPhone, setMaskedPhone] = useState(existingMaskedPhone || '');
  const [carrierHint, setCarrierHint] = useState('');
  const [secondsRemaining, setSecondsRemaining] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const liveValidation = validateMobileNumberFormat(mobileInput);

  useEffect(() => {
    if (isOpen) {
      setStep('phone');
      setMobileInput('');
      setOtpInput('');
      setError(null);
      setSecondsRemaining(0);
      setMaskedPhone(existingMaskedPhone || '');
    }
  }, [isOpen, existingMaskedPhone]);

  useEffect(() => {
    if (secondsRemaining <= 0) return;
    const timer = setInterval(() => {
      setSecondsRemaining(prev => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [secondsRemaining]);

  if (!isOpen) return null;

  const handleSendOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!liveValidation.valid || !liveValidation.formattedE164) {
      setError(liveValidation.error || 'Enter a valid mobile number.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await sendDoctorPhoneOtp(liveValidation.formattedE164);
      setMaskedPhone(res.maskedPhone);
      setCarrierHint(res.carrierHint || liveValidation.carrierHint || '');
      setSecondsRemaining(res.expiresInSeconds || 300);
      setStep('otp');
    } catch (err: any) {
      setError(err.message || 'Unable to send verification code.');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(otpInput.trim())) {
      setError('Enter the 6-digit SMS verification code.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const status = await verifyDoctorPhoneOtp(otpInput.trim());
      setMaskedPhone(status.maskedPhone || maskedPhone);
      setStep('done');
      setTimeout(() => {
        onVerified(status.maskedPhone || maskedPhone);
      }, 900);
    } catch (err: any) {
      setError(err.message || 'Invalid verification code.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="doc-phone-verify-title"
    >
      <div className="w-full max-w-md bg-[var(--color-surface)] text-[var(--color-ink)] rounded-2xl border border-[var(--color-line)] shadow-xl p-6 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--color-primary)]">
              <ShieldCheck size={16} />
              <span>AES-256 Encrypted Contact Vault</span>
            </div>
            <h2 id="doc-phone-verify-title" className="font-display text-xl font-semibold">
              {isReverification
                ? 'Update & Re-Verify Mobile Number'
                : 'Verify Your Clinical Mobile Number'}
            </h2>
            <p className="text-xs text-[var(--color-muted)] leading-relaxed">
              Required for masked PSTN doctor-patient calling. Your personal number is encrypted at rest and never shown to patients.
            </p>
            {isReverification && existingMaskedPhone && (
              <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400 pt-1">
                Current verified number: <span className="font-mono">{existingMaskedPhone}</span> (remains active until your new number is confirmed)
              </p>
            )}
          </div>
          {!mandatory && onClose && (
            <button
              type="button"
              onClick={onClose}
              className="text-xs text-[var(--color-muted)] hover:text-[var(--color-ink)] px-2 py-1"
            >
              Close
            </button>
          )}
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/50 flex items-start gap-2.5 text-xs text-red-800 dark:text-red-200">
            <AlertCircle size={15} className="shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {step === 'phone' && (
          <form onSubmit={handleSendOtp} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="doctor-mobile-input" className="text-xs font-semibold text-[var(--color-ink)] block">
                Mobile Number (India +91)
              </label>
              <IndianPhoneInput
                id="doctor-mobile-input"
                value={mobileInput}
                onChange={val => {
                  setMobileInput(val);
                  setError(null);
                }}
                placeholder="98765 43210"
                autoComplete="tel-national"
                required
              />
              {mobileInput.length > 2 && (
                <p className={`text-[11px] ${liveValidation.valid ? 'text-emerald-700 dark:text-emerald-400' : 'text-[var(--color-muted)]'}`}>
                  {liveValidation.valid
                    ? `Format valid • ${liveValidation.carrierHint}`
                    : liveValidation.error}
                </p>
              )}
            </div>

            <div className="p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] flex items-center gap-2.5 text-[11px] text-[var(--color-muted)]">
              <Lock size={14} className="shrink-0 text-[var(--color-primary)]" />
              <span>Only masked identifiers (e.g. +91 ••••••3210) appear in portals and audit logs.</span>
            </div>

            <button
              type="submit"
              disabled={loading || !liveValidation.valid}
              className="w-full btn-primary py-3 text-xs font-semibold rounded-xl min-h-[44px] disabled:opacity-50"
            >
              {loading ? 'Sending 6-Digit Code...' : 'Send 6-Digit Verification Code'}
            </button>
          </form>
        )}

        {step === 'otp' && (
          <form onSubmit={handleVerifyOtp} className="space-y-4">
            <div className="p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-xs space-y-1">
              <p className="font-semibold text-[var(--color-ink)]">
                Code sent to {maskedPhone}
              </p>
              <p className="text-[var(--color-muted)]">
                {carrierHint ? `${carrierHint} • ` : ''}
                {secondsRemaining > 0
                  ? `Expires in ${Math.floor(secondsRemaining / 60)}:${String(secondsRemaining % 60).padStart(2, '0')}`
                  : 'Code expired — request a new code'}
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="doctor-otp-input" className="text-xs font-semibold text-[var(--color-ink)] block">
                6-Digit SMS Verification Code
              </label>
              <input
                id="doctor-otp-input"
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={otpInput}
                onChange={e => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                className="input-field text-center tracking-[0.4em] font-mono text-base"
                required
              />
            </div>

            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setStep('phone');
                  setOtpInput('');
                  setError(null);
                }}
                className="flex-1 btn-outline py-2.5 text-xs font-semibold min-h-[44px] flex items-center justify-center gap-1.5"
              >
                <RefreshCw size={13} /> Change Number
              </button>
              <button
                type="submit"
                disabled={loading || otpInput.length !== 6}
                className="flex-1 btn-primary py-2.5 text-xs font-semibold min-h-[44px] disabled:opacity-50"
              >
                {loading ? 'Verifying...' : 'Verify & Unlock Portal'}
              </button>
            </div>
          </form>
        )}

        {step === 'done' && (
          <div className="py-4 text-center space-y-2">
            <CheckCircle2 size={36} className="mx-auto text-emerald-600" />
            <p className="font-semibold text-sm text-[var(--color-ink)]">
              Mobile Number Verified ({maskedPhone})
            </p>
            <p className="text-xs text-[var(--color-muted)]">
              Encrypted in isolated telephony KMS. Calling features are now enabled.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
