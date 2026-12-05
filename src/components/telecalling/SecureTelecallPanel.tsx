import React, { useEffect, useState } from 'react';
import {
  Phone,
  PhoneOff,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Clock,
  AlertCircle,
  CheckCircle2,
  FileText,
  History,
} from 'lucide-react';
import {
  CanonicalCallStatus,
  TelecallSession,
  controlMaskedCall,
  getAppointmentCallWindowState,
  initiateMaskedCall,
  savePostCallClinicalNotes,
  subscribeToAppointmentCalls,
} from '../../services/telecalling/telecallingClient';

export interface TelecallAppointmentSummary {
  id: string;
  status?: string;
  date?: string;
  time?: string;
  startTimestamp?: string;
  endTimestamp?: string;
  durationMinutes?: number;
  doctorName?: string;
  patientName?: string;
  hospitalName?: string;
  postCallNotes?: string;
}

interface SecureTelecallPanelProps {
  appointment: TelecallAppointmentSummary;
  role: 'patient' | 'doctor';
  doctorPhoneVerified?: boolean;
  onRequireDoctorVerification?: () => void;
}

const FAILURE_GUIDANCE: Partial<Record<CanonicalCallStatus, string>> = {
  Busy: 'The other party’s line is currently busy. Wait a moment and tap Reconnect.',
  Declined: 'The call was not answered or was declined. You can retry within the appointment window.',
  Failed: 'PSTN carrier connection dropped. Check your cellular signal and tap Reconnect.',
};

const DISPLAY_STATUS_LABEL: Record<CanonicalCallStatus, string> = {
  Connecting: 'Dialing...',
  Ringing: 'Ringing...',
  Ongoing: 'Connected',
  Hold: 'On Hold',
  Completed: 'Ended',
  Busy: 'Busy',
  Declined: 'Declined',
  Failed: 'Failed',
};

export function SecureTelecallPanel({
  appointment,
  role,
  doctorPhoneVerified = true,
  onRequireDoctorVerification,
}: SecureTelecallPanelProps) {
  const [calls, setCalls] = useState<TelecallSession[]>([]);
  const [activeCall, setActiveCall] = useState<TelecallSession | null>(null);
  const [durationLimitMin, setDurationLimitMin] = useState(30);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [notes, setNotes] = useState(appointment.postCallNotes || '');
  const [notesSaved, setNotesSaved] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const windowState = getAppointmentCallWindowState(appointment);

  useEffect(() => {
    if (!appointment.id) return;
    const unsub = subscribeToAppointmentCalls(appointment.id, list => {
      setCalls(list);
      if (list.length > 0) {
        setActiveCall(list[0]);
      }
    });
    return unsub;
  }, [appointment.id]);

  useEffect(() => {
    if (!activeCall || !['Ongoing', 'Hold'].includes(activeCall.status)) {
      setElapsedSeconds(activeCall?.durationSeconds || 0);
      return;
    }
    const startedMs = new Date(activeCall.startedAt).getTime();
    const tick = () => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedMs) / 1000)));
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [activeCall?.callId, activeCall?.status, activeCall?.startedAt]);

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const handleStartCall = async (isReconnect = false) => {
    if (role === 'doctor' && !doctorPhoneVerified) {
      onRequireDoctorVerification?.();
      return;
    }
    setBusyAction(true);
    setError(null);
    try {
      const session = await initiateMaskedCall(
        appointment.id,
        durationLimitMin * 60,
        isReconnect
      );
      setActiveCall(session);
    } catch (err: any) {
      setError(err.message || 'Unable to connect masked call.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleControl = async (action: 'hold' | 'resume' | 'end') => {
    if (!activeCall) return;
    setBusyAction(true);
    setError(null);
    try {
      const updated = await controlMaskedCall(appointment.id, activeCall.callId, action);
      setActiveCall(updated);
    } catch (err: any) {
      setError(err.message || `Failed to ${action} call.`);
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveNotes = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCall || !notes.trim()) return;
    setBusyAction(true);
    setError(null);
    try {
      await savePostCallClinicalNotes(appointment.id, activeCall.callId, notes.trim());
      setNotesSaved(true);
      setTimeout(() => setNotesSaved(false), 3000);
    } catch (err: any) {
      setError(err.message || 'Failed to save clinical notes.');
    } finally {
      setBusyAction(false);
    }
  };

  const isInProgress = Boolean(
    activeCall && ['Connecting', 'Ringing', 'Ongoing', 'Hold'].includes(activeCall.status)
  );
  const canReconnect = Boolean(
    activeCall && ['Busy', 'Declined', 'Failed'].includes(activeCall.status) && windowState.canCall
  );

  return (
    <div className="rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface)] p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--color-line)] pb-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--color-primary)]">
            <ShieldCheck size={15} />
            <span>Number-Masked PSTN Consultation</span>
          </div>
          <p className="text-xs text-[var(--color-muted)]">
            {role === 'patient'
              ? `Doctor: ${appointment.doctorName || 'Attending Specialist'}`
              : `Patient: ${appointment.patientName || 'Registered Patient'}`}
            {' • '}Personal phone numbers remain hidden.
          </p>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold ${
            windowState.canCall
              ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
              : 'bg-[var(--color-surface-subtle)] text-[var(--color-muted)]'
          }`}
        >
          <Clock size={12} />
          {windowState.phase === 'active' ? 'Window Active' : 'Window Restricted'}
        </span>
      </div>

      {!windowState.canCall && (
        <div className="p-3 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-xs text-[var(--color-muted)] flex items-center gap-2">
          <Clock size={14} className="shrink-0 text-[var(--color-primary)]" />
          <span>{windowState.message}</span>
        </div>
      )}

      {role === 'doctor' && !doctorPhoneVerified && (
        <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/50 flex items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200">
          <span>Verify your mobile number before placing or receiving masked calls.</span>
          <button
            type="button"
            onClick={onRequireDoctorVerification}
            className="btn-primary px-3 py-1.5 text-xs font-semibold shrink-0"
          >
            Verify Now
          </button>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/50 flex items-start gap-2 text-xs text-red-800 dark:text-red-200">
          <AlertCircle size={15} className="shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Active Call Status Card */}
      {activeCall && (
        <div className="p-4 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] uppercase tracking-wider text-[var(--color-muted)] font-semibold">
                Virtual Masked Line
              </p>
              <p className="font-mono text-sm font-semibold text-[var(--color-ink)]">
                {activeCall.virtualNumberMasked}
              </p>
            </div>
            <div className="text-right">
              <span className="inline-block px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[var(--color-primary)] text-white">
                {DISPLAY_STATUS_LABEL[activeCall.status] || activeCall.status}
              </span>
              <p className="font-mono text-xs text-[var(--color-muted)] mt-1">
                {formatTimer(elapsedSeconds)}
              </p>
            </div>
          </div>

          {FAILURE_GUIDANCE[activeCall.status] && (
            <p className="text-xs text-amber-800 dark:text-amber-300">
              {FAILURE_GUIDANCE[activeCall.status]}
            </p>
          )}

          {isInProgress && (
            <div className="flex flex-wrap gap-2">
              {activeCall.status === 'Hold' ? (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => handleControl('resume')}
                  className="btn-outline px-4 py-2 text-xs font-semibold flex items-center gap-1.5 min-h-[40px]"
                >
                  <Play size={14} /> Resume Call
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => handleControl('hold')}
                  className="btn-outline px-4 py-2 text-xs font-semibold flex items-center gap-1.5 min-h-[40px]"
                >
                  <Pause size={14} /> Hold
                </button>
              )}

              <button
                type="button"
                disabled={busyAction}
                onClick={() => handleControl('end')}
                className="bg-red-600 hover:bg-red-700 text-white px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[40px]"
              >
                <PhoneOff size={14} /> End Call
              </button>
            </div>
          )}
        </div>
      )}

      {/* Primary Initiate / Call Back / Reconnect Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        {role === 'doctor' && (
          <div className="flex items-center gap-2 text-xs">
            <label htmlFor={`dur-${appointment.id}`} className="text-[var(--color-muted)] font-medium">
              Call Limit:
            </label>
            <select
              id={`dur-${appointment.id}`}
              value={durationLimitMin}
              onChange={e => setDurationLimitMin(Number(e.target.value))}
              className="input-field py-1.5 px-2.5 text-xs w-auto"
              disabled={isInProgress}
            >
              <option value={15}>15 min</option>
              <option value={30}>30 min</option>
              <option value={45}>45 min</option>
              <option value={60}>60 min</option>
            </select>
          </div>
        )}

        <div className="flex flex-wrap gap-2 sm:ml-auto">
          {!isInProgress && (
            <button
              type="button"
              disabled={
                busyAction ||
                !windowState.canCall ||
                (role === 'doctor' && !doctorPhoneVerified)
              }
              onClick={() => handleStartCall(false)}
              className="btn-primary px-5 py-2.5 text-xs font-semibold flex items-center gap-2 min-h-[44px] disabled:opacity-50"
            >
              <Phone size={15} />
              {busyAction
                ? 'Bridging PSTN Call...'
                : role === 'doctor'
                  ? 'Call Back Patient'
                  : 'Call Doctor'}
            </button>
          )}

          {canReconnect && (
            <button
              type="button"
              disabled={busyAction}
              onClick={() => handleStartCall(true)}
              className="btn-outline px-4 py-2.5 text-xs font-semibold flex items-center gap-1.5 min-h-[44px]"
            >
              <RefreshCw size={14} /> Reconnect Call
            </button>
          )}
        </div>
      </div>

      {/* Doctor Post-Call Clinical Note Integration */}
      {role === 'doctor' && activeCall && (
        <form onSubmit={handleSaveNotes} className="pt-3 border-t border-[var(--color-line)] space-y-2">
          <label htmlFor={`notes-${appointment.id}`} className="flex items-center gap-1.5 text-xs font-semibold text-[var(--color-ink)]">
            <FileText size={14} className="text-[var(--color-primary)]" />
            Post-Call Clinical Note
          </label>
          <textarea
            id={`notes-${appointment.id}`}
            rows={2}
            value={notes}
            onChange={e => setNotes(e.target.value)}
            placeholder="Record call summary, follow-up instructions, or prescription review..."
            className="input-field text-xs"
          />
          <div className="flex items-center justify-between">
            {notesSaved ? (
              <span className="text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                <CheckCircle2 size={14} /> Saved to appointment record
              </span>
            ) : (
              <span className="text-[11px] text-[var(--color-muted)]">
                Synced with appointment record
              </span>
            )}
            <button
              type="submit"
              disabled={busyAction || !notes.trim()}
              className="btn-outline px-4 py-1.5 text-xs font-semibold disabled:opacity-50"
            >
              Save Call Note
            </button>
          </div>
        </form>
      )}

      {/* Masked Call History */}
      {calls.length > 0 && (
        <div className="pt-3 border-t border-[var(--color-line)] space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--color-muted)]">
            <History size={13} />
            <span>Call History (Virtual IDs Only)</span>
          </div>
          <div className="space-y-1.5">
            {calls.slice(0, 3).map(item => (
              <div
                key={item.callId}
                className="flex items-center justify-between text-[11px] px-3 py-2 rounded-lg bg-[var(--color-surface-subtle)]"
              >
                <span className="font-mono text-[var(--color-ink)]">{item.virtualNumberMasked}</span>
                <span className="text-[var(--color-muted)]">
                  {item.status} • {item.initiatedByRole === 'doctor' ? 'Doctor Call Back' : 'Patient Call'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
