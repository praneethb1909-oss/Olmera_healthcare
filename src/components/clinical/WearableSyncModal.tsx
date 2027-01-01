import React, { useState, useEffect } from 'react';
import {
  Activity, X, RefreshCw, CheckCircle2,
  ShieldCheck, AlertCircle, Watch, Save
} from 'lucide-react';
import {
  vitalsDeviceService,
  persistVitalsEntryToFirestore,
  WearableDeviceState,
  VitalsEntry,
} from '../../services/clinical/vitalsDeviceService';
import { useAuth } from '../../contexts/AuthContext';

interface WearableSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  onVitalsSynced?: (entry: VitalsEntry) => void;
}

export function WearableSyncModal({ isOpen, onClose, onVitalsSynced }: WearableSyncModalProps) {
  const { user } = useAuth();
  const [devices, setDevices] = useState<WearableDeviceState[]>([]);
  const [saving, setSaving] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [systolic, setSystolic] = useState('');
  const [diastolic, setDiastolic] = useState('');
  const [pulse, setPulse] = useState('');
  const [spo2, setSpo2] = useState('');
  const [fastingGlucose, setFastingGlucose] = useState('');
  const [weightKg, setWeightKg] = useState('');
  const [dailySteps, setDailySteps] = useState('');
  const [sleepHours, setSleepHours] = useState('');

  useEffect(() => {
    if (user && isOpen) {
      setDevices(vitalsDeviceService.getConnectedDevices(user.uid));
      setSyncNotice(null);
      setErrorMsg(null);
      setSuccessMsg(null);
    }
  }, [user, isOpen]);

  if (!isOpen) return null;

  const parseOptionalNumber = (raw: string): number | undefined => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setErrorMsg('Please sign in to record your health readings.');
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);

    const payload = {
      systolicBp: parseOptionalNumber(systolic),
      diastolicBp: parseOptionalNumber(diastolic),
      pulseBpm: parseOptionalNumber(pulse),
      spo2Percent: parseOptionalNumber(spo2),
      bloodGlucoseFasting: parseOptionalNumber(fastingGlucose),
      weightKg: parseOptionalNumber(weightKg),
      dailySteps: parseOptionalNumber(dailySteps),
      sleepHours: parseOptionalNumber(sleepHours),
    };

    const hasAnyValue = Object.values(payload).some((v) => v !== undefined);
    if (!hasAnyValue) {
      setErrorMsg('Enter at least one actual reading before saving.');
      return;
    }

    if ((payload.systolicBp !== undefined) !== (payload.diastolicBp !== undefined)) {
      setErrorMsg('Enter both systolic and diastolic blood pressure values.');
      return;
    }

    setSaving(true);
    try {
      const saved = vitalsDeviceService.recordManualVitals(user.uid, payload);
      await persistVitalsEntryToFirestore(user.uid, saved);
      setSuccessMsg('Vitals saved to your patient record.');
      setSystolic('');
      setDiastolic('');
      setPulse('');
      setSpo2('');
      setFastingGlucose('');
      setWeightKg('');
      setDailySteps('');
      setSleepHours('');
      if (onVitalsSynced) onVitalsSynced(saved);
    } catch (err: any) {
      console.error('Failed to persist manual vitals:', err);
      setErrorMsg(err?.message || 'Unable to save vitals to the cloud right now.');
    } finally {
      setSaving(false);
    }
  };

  const handleAttemptSync = (platform: 'apple_health' | 'google_health_connect') => {
    if (!user) return;
    const res = vitalsDeviceService.syncWearableData(user.uid, platform);
    setSyncNotice(
      res.message ||
        'No live wearable bridge is connected in this browser session. Enter your readings manually below.'
    );
  };

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4 font-ui">
      <div className="bg-[var(--color-surface)] text-[var(--color-ink)] w-full max-w-xl rounded-3xl shadow-2xl border border-[var(--color-line)] max-h-[90vh] overflow-hidden flex flex-col animate-scaleIn">
        {/* Header */}
        <div className="p-6 bg-[var(--color-primary)] text-white flex items-center justify-between border-b border-white/10 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-white/10 flex items-center justify-center border border-white/20">
              <Activity size={20} className="text-[var(--color-mist)]" />
            </div>
            <div>
              <h3 className="font-display font-semibold text-lg text-white">
                Log Vitals &amp; Health Devices
              </h3>
              <p className="text-xs text-[var(--color-mist)] mt-0.5">
                Record verified readings directly to your Olmera patient record
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center text-white/80 hover:text-white hover:bg-white/10 rounded-xl transition-colors"
            aria-label="Close modal"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 p-6 overflow-y-auto space-y-6">
          {errorMsg && (
            <div
              role="alert"
              className="p-4 rounded-2xl border border-[var(--color-rose)]/40 bg-[var(--color-surface-subtle)] flex items-start gap-3 text-xs text-[var(--color-rose)]"
            >
              <AlertCircle size={16} className="shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-4 rounded-2xl border border-[var(--color-primary)]/40 bg-[var(--color-primary-subtle)] flex items-start gap-3 text-xs text-[var(--color-ink)]">
              <CheckCircle2 size={16} className="text-[var(--color-primary)] shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {syncNotice && (
            <div className="p-4 rounded-2xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] flex items-start gap-3 text-xs text-[var(--color-muted)]">
              <AlertCircle size={16} className="text-[var(--color-primary)] shrink-0 mt-0.5" />
              <span>{syncNotice}</span>
            </div>
          )}

          {/* Manual Vitals Entry */}
          <form onSubmit={handleSaveManual} className="space-y-4">
            <div>
              <h4 className="font-display font-semibold text-base text-[var(--color-ink)]">
                Record Actual Reading
              </h4>
              <p className="text-xs text-[var(--color-muted)] mt-0.5">
                Leave any unmeasured field blank. Only values you enter will be stored.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-[var(--color-muted)]">Systolic BP (mmHg)</span>
                <input
                  type="number"
                  min={40}
                  max={300}
                  value={systolic}
                  onChange={(e) => setSystolic(e.target.value)}
                  placeholder="Enter reading"
                  className="input-field w-full min-h-[44px] text-sm"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-[var(--color-muted)]">Diastolic BP (mmHg)</span>
                <input
                  type="number"
                  min={20}
                  max={200}
                  value={diastolic}
                  onChange={(e) => setDiastolic(e.target.value)}
                  placeholder="Enter reading"
                  className="input-field w-full min-h-[44px] text-sm"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-[var(--color-muted)]">Resting Pulse (BPM)</span>
                <input
                  type="number"
                  min={20}
                  max={260}
                  value={pulse}
                  onChange={(e) => setPulse(e.target.value)}
                  placeholder="Enter reading"
                  className="input-field w-full min-h-[44px] text-sm"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-[var(--color-muted)]">SpO2 (%)</span>
                <input
                  type="number"
                  min={50}
                  max={100}
                  value={spo2}
                  onChange={(e) => setSpo2(e.target.value)}
                  placeholder="Enter reading"
                  className="input-field w-full min-h-[44px] text-sm"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-[var(--color-muted)]">Fasting Sugar (mg/dL)</span>
                <input
                  type="number"
                  min={20}
                  max={800}
                  value={fastingGlucose}
                  onChange={(e) => setFastingGlucose(e.target.value)}
                  placeholder="Enter reading"
                  className="input-field w-full min-h-[44px] text-sm"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-[var(--color-muted)]">Weight (kg)</span>
                <input
                  type="number"
                  step="0.1"
                  min={1}
                  max={400}
                  value={weightKg}
                  onChange={(e) => setWeightKg(e.target.value)}
                  placeholder="Enter reading"
                  className="input-field w-full min-h-[44px] text-sm"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-[var(--color-muted)]">Daily Steps</span>
                <input
                  type="number"
                  min={0}
                  max={200000}
                  value={dailySteps}
                  onChange={(e) => setDailySteps(e.target.value)}
                  placeholder="Enter count"
                  className="input-field w-full min-h-[44px] text-sm"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium text-[var(--color-muted)]">Sleep (Hours)</span>
                <input
                  type="number"
                  step="0.1"
                  min={0}
                  max={24}
                  value={sleepHours}
                  onChange={(e) => setSleepHours(e.target.value)}
                  placeholder="Enter hours"
                  className="input-field w-full min-h-[44px] text-sm"
                />
              </label>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="btn-primary w-full min-h-[44px] px-4 py-2.5 text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <Save size={16} />
              <span>{saving ? 'Saving Reading...' : 'Save Vitals Reading'}</span>
            </button>
          </form>

          {/* Wearable Sync Status */}
          <div className="space-y-3 pt-4 border-t border-[var(--color-line)]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                Connected Wearables ({devices.length})
              </span>
            </div>

            {devices.length === 0 ? (
              <div className="p-4 rounded-2xl border border-dashed border-[var(--color-line)] bg-[var(--color-surface-subtle)] space-y-3">
                <div className="flex items-start gap-3">
                  <Watch size={18} className="text-[var(--color-muted)] shrink-0 mt-0.5" />
                  <div className="text-xs text-[var(--color-muted)] leading-relaxed">
                    <p className="font-semibold text-[var(--color-ink)]">No wearable devices linked</p>
                    <p className="mt-0.5">
                      Direct Apple HealthKit and Google Health Connect sync requires the mobile companion bridge. Check availability or log readings manually above.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => handleAttemptSync('apple_health')}
                    className="btn-outline px-3 min-h-[40px] text-xs inline-flex items-center gap-1.5"
                  >
                    <RefreshCw size={13} />
                    <span>Check Apple Health</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAttemptSync('google_health_connect')}
                    className="btn-outline px-3 min-h-[40px] text-xs inline-flex items-center gap-1.5"
                  >
                    <RefreshCw size={13} />
                    <span>Check Health Connect</span>
                  </button>
                </div>
              </div>
            ) : (
              devices.map((dev) => (
                <div
                  key={dev.platform}
                  className="p-4 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-2xl flex items-center justify-between gap-3"
                >
                  <div>
                    <h5 className="text-sm font-semibold text-[var(--color-ink)]">{dev.deviceName}</h5>
                    <p className="text-xs text-[var(--color-muted)]">
                      {dev.lastSyncTimestamp
                        ? `Last synced ${new Date(dev.lastSyncTimestamp).toLocaleString()}`
                        : 'Not synced yet'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleAttemptSync(dev.platform as 'apple_health' | 'google_health_connect')}
                    className="btn-outline px-3 min-h-[40px] text-xs inline-flex items-center gap-1.5"
                  >
                    <RefreshCw size={13} />
                    <span>Sync</span>
                  </button>
                </div>
              ))
            )}
          </div>

          <div className="p-4 bg-[var(--color-surface-subtle)] border border-[var(--color-line)] rounded-2xl flex items-start gap-3 text-xs text-[var(--color-muted)] leading-relaxed">
            <ShieldCheck size={16} className="text-[var(--color-primary)] shrink-0 mt-0.5" />
            <span>
              Only actual measurements you submit or sync from a verified device are saved to your chart.
            </span>
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 bg-[var(--color-surface-subtle)] border-t border-[var(--color-line)] flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="btn-outline px-5 min-h-[44px] text-xs font-semibold"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
