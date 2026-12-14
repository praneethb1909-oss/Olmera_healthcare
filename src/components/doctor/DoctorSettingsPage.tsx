import React, { useState, useEffect } from 'react';
import {
  Settings, Bell, Shield, Clock, Video, Save, CheckCircle2,
  AlertTriangle, Key, Moon, Sun, Lock, Activity, Smartphone, Plus, Trash2, MapPin
} from 'lucide-react';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useAuth } from '../../contexts/AuthContext';
import { masterAdminService } from '../../services/admin/masterAdminService';
import { doctorManagementService, DoctorAccount } from '../../services/clinical/doctorManagementService';
import {
  ConsultationSlotType,
  DEFAULT_HOSPITAL_LOCATIONS,
  DoctorSlotWindow,
  validateSlotWindows,
} from '../../services/clinical/slotManagement';
import { applyThemeMode, getInitialDarkMode } from '../../utils/theme';

type SettingsTab = 'preferences' | 'security' | 'notifications';

interface DoctorPreferences {
  workingHours: string;
  consultationDurationMins: number;
  telehealthEnabled: boolean;
  autoRemindFollowUps: boolean;
  emailAlerts: boolean;
  smsAlerts: boolean;
  juniorSubmissionAlerts: boolean;
  urgentTelemetryAlerts: boolean;
  requireOtpOnLogin: boolean;
  slotWindows: DoctorSlotWindow[];
}

const DEFAULT_SLOT_WINDOWS: DoctorSlotWindow[] = [
  {
    id: 'win-morning-opd',
    slotType: 'In-person',
    startTime: '10:00',
    endTime: '12:00',
    durationMinutes: 20,
    locationName: DEFAULT_HOSPITAL_LOCATIONS[0],
  },
  {
    id: 'win-afternoon-tele',
    slotType: 'Tele-consultation',
    startTime: '16:00',
    endTime: '18:00',
    durationMinutes: 15,
    locationName: 'Tele-consultation (Remote PSTN / Video)',
  },
];

const DEFAULT_PREFS: DoctorPreferences = {
  workingHours: '09:00 AM – 06:00 PM',
  consultationDurationMins: 20,
  telehealthEnabled: true,
  autoRemindFollowUps: true,
  emailAlerts: true,
  smsAlerts: false,
  juniorSubmissionAlerts: true,
  urgentTelemetryAlerts: true,
  requireOtpOnLogin: true,
  slotWindows: DEFAULT_SLOT_WINDOWS,
};

export function DoctorSettingsPage() {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState<SettingsTab>('preferences');
  const [activeDoctor, setActiveDoctor] = useState<DoctorAccount>(() =>
    doctorManagementService.resolveActiveDoctor(user?.email, user?.uid)
  );
  const [prefs, setPrefs] = useState<DoctorPreferences>(DEFAULT_PREFS);
  const [customDurationMode, setCustomDurationMode] = useState(false);
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => getInitialDarkMode());

  // Password / Access Code change
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const docAcc = doctorManagementService.resolveActiveDoctor(user?.email, user?.uid);
    setActiveDoctor(docAcc);
    try {
      const saved = localStorage.getItem(`olmera_doctor_settings_${docAcc.id}`);
      if (saved) {
        setPrefs({ ...DEFAULT_PREFS, ...JSON.parse(saved) });
      }
    } catch {
      // ignore storage errors
    }
  }, [user?.email, user?.uid]);

  const showToast = (type: 'success' | 'error', text: string) => {
    setBanner({ type, text });
    setTimeout(() => setBanner(null), 5000);
  };

  const handleSavePreferences = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const validation = validateSlotWindows(prefs.slotWindows);
    if (!validation.valid) {
      showToast('error', validation.error || 'Please fix overlapping or invalid slot windows.');
      return;
    }

    localStorage.setItem(`olmera_doctor_settings_${activeDoctor.id}`, JSON.stringify(prefs));

    await masterAdminService.updateDoctorSchedule(activeDoctor.email || activeDoctor.id, {
      slot_duration_minutes: prefs.consultationDurationMins,
      slot_windows: prefs.slotWindows,
    });

    const targetUid = user?.uid || activeDoctor.id;
    if (targetUid) {
      await setDoc(
        doc(db, 'doctors', targetUid),
        {
          slot_duration_minutes: prefs.consultationDurationMins,
          slot_windows: prefs.slotWindows,
          telehealth_enabled: prefs.telehealthEnabled,
          updated_at: new Date().toISOString(),
        },
        { merge: true }
      ).catch(err => {
        console.warn('[DoctorSettings] Firestore sync warning:', err);
      });
    }

    showToast('success', 'Consultation slot durations, multi-location windows, and preferences saved.');
  };

  const handleToggleTheme = () => {
    const nextDark = !isDarkMode;
    setIsDarkMode(nextDark);
    applyThemeMode(nextDark);
  };

  const addSlotWindow = (slotType: ConsultationSlotType) => {
    const next: DoctorSlotWindow = {
      id: `win-${Date.now().toString(36)}`,
      slotType,
      startTime: slotType === 'In-person' ? '11:30' : '18:00',
      endTime: slotType === 'In-person' ? '13:00' : '19:30',
      durationMinutes: prefs.consultationDurationMins || 20,
      locationName:
        slotType === 'Tele-consultation'
          ? 'Tele-consultation (Remote PSTN / Video)'
          : DEFAULT_HOSPITAL_LOCATIONS[0],
    };
    setPrefs(prev => ({ ...prev, slotWindows: [...prev.slotWindows, next] }));
  };

  const updateSlotWindow = (id: string, patch: Partial<DoctorSlotWindow>) => {
    setPrefs(prev => ({
      ...prev,
      slotWindows: prev.slotWindows.map(w => (w.id === id ? { ...w, ...patch } : w)),
    }));
  };

  const removeSlotWindow = (id: string) => {
    setPrefs(prev => ({
      ...prev,
      slotWindows: prev.slotWindows.filter(w => w.id !== id),
    }));
  };

  const handleUpdatePassword = (e: React.FormEvent) => {
    e.preventDefault();
    if (currentPassword !== activeDoctor.accessCode) {
      showToast('error', 'Current password / access code does not match.');
      return;
    }
    if (newPassword.trim().length < 6) {
      showToast('error', 'New password must be at least 6 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      showToast('error', 'New password and confirmation do not match.');
      return;
    }

    const all = doctorManagementService.getAllDoctors();
    const target = all.find(d => d.id === activeDoctor.id);
    if (target) {
      target.accessCode = newPassword.trim();
      target.updatedAt = new Date().toISOString();
      localStorage.setItem('olmera_doctor_accounts_v1', JSON.stringify(all));
      doctorManagementService.setActiveDoctorSession(target);
      setActiveDoctor(target);
    }

    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    showToast('success', 'Login password / clinical access code updated securely.');
  };

  const isSenior = activeDoctor.hierarchyRole === 'senior_consultant';

  return (
    <div className="space-y-6 animate-fadeIn pb-16 font-ui text-[var(--color-ink)]">
      {/* Feedback Banner */}
      {banner && (
        <div
          className={`p-4 rounded-2xl border text-xs sm:text-sm font-medium flex items-center justify-between animate-fadeIn ${
            banner.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              : 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {banner.type === 'success' ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}
            <span>{banner.text}</span>
          </div>
          <button onClick={() => setBanner(null)} className="px-2 font-bold">✕</button>
        </div>
      )}

      {/* Header */}
      <div className="card p-6 sm:p-8 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 bg-[var(--color-surface-subtle)] rounded-full text-xs font-semibold text-[var(--color-primary)] border border-[var(--color-line)] mb-2">
            <Settings size={14} /> Doctor Portal Settings
          </div>
          <h1 className="text-2xl sm:text-3xl font-display font-semibold text-[var(--color-ink)]">
            Account, Security & Clinical Preferences
          </h1>
          <p className="text-xs sm:text-sm text-[var(--color-muted)] mt-1">
            Signed in as <strong>{activeDoctor.fullName}</strong> ({isSenior ? 'Senior Consultant' : 'Junior Resident'}) • {activeDoctor.hospitalName}
          </p>
        </div>

        <button
          type="button"
          onClick={handleToggleTheme}
          className="btn-outline px-4 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2 min-h-[44px] self-start md:self-auto"
        >
          {isDarkMode ? <Sun size={16} /> : <Moon size={16} />}
          <span>{isDarkMode ? 'Switch to Light Parchment' : 'Switch to Dark Mode'}</span>
        </button>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2">
        {[
          { id: 'preferences', label: 'Practice Preferences', icon: Activity },
          { id: 'security', label: 'Security & Password', icon: Shield },
          { id: 'notifications', label: 'Clinical Notifications', icon: Bell },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id as SettingsTab)}
            className={`px-4 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all min-h-[44px] ${
              activeTab === tab.id
                ? 'bg-[var(--color-primary)] text-white shadow-sm'
                : 'bg-[var(--color-surface)] text-[var(--color-muted)] border border-[var(--color-line)] hover:text-[var(--color-ink)]'
            }`}
          >
            <tab.icon size={15} />
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {/* TAB 1: PRACTICE PREFERENCES */}
      {activeTab === 'preferences' && (
        <form onSubmit={handleSavePreferences} className="card p-6 sm:p-8 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl shadow-sm space-y-6">
          <h2 className="text-xl font-display font-semibold text-[var(--color-ink)] border-b border-[var(--color-line)] pb-3">
            Consultation & Schedule Preferences
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 text-sm">
            <div>
              <label className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                Standard OPD Working Hours
              </label>
              <div className="relative">
                <Clock size={16} className="absolute left-3.5 top-3.5 text-[var(--color-muted)]" />
                <input
                  type="text"
                  value={prefs.workingHours}
                  onChange={(e) => setPrefs({ ...prefs, workingHours: e.target.value })}
                  className="w-full pl-10 pr-4 py-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-sm"
                />
              </div>
            </div>

            <div>
              <label className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1.5">
                Default Consultation Slot Duration
              </label>
              <div className="flex gap-2">
                <select
                  value={customDurationMode || ![10, 15, 20, 30, 45, 60].includes(prefs.consultationDurationMins) ? 'custom' : prefs.consultationDurationMins}
                  onChange={(e) => {
                    if (e.target.value === 'custom') {
                      setCustomDurationMode(true);
                    } else {
                      setCustomDurationMode(false);
                      setPrefs({ ...prefs, consultationDurationMins: Number(e.target.value) });
                    }
                  }}
                  className="flex-1 p-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-sm"
                >
                  <option value={10}>10 Minutes (Quick Check-In)</option>
                  <option value={15}>15 Minutes (Rapid Triage)</option>
                  <option value={20}>20 Minutes (Standard OPD)</option>
                  <option value={30}>30 Minutes (Comprehensive Review)</option>
                  <option value={45}>45 Minutes (Complex Specialist)</option>
                  <option value={60}>60 Minutes (Extended Evaluation)</option>
                  <option value="custom">Custom Duration (min)</option>
                </select>
                {(customDurationMode || ![10, 15, 20, 30, 45, 60].includes(prefs.consultationDurationMins)) && (
                  <input
                    type="number"
                    min={5}
                    max={120}
                    value={prefs.consultationDurationMins}
                    onChange={(e) => setPrefs({ ...prefs, consultationDurationMins: Math.max(5, Math.min(120, Number(e.target.value) || 10)) })}
                    className="w-24 p-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-sm font-semibold text-center"
                    aria-label="Custom slot duration in minutes"
                  />
                )}
              </div>
            </div>
          </div>

          {/* Multi-Window, Dual-Type & Multi-Location Availability Builder */}
          <div className="space-y-4 pt-4 border-t border-[var(--color-line)]">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[var(--color-ink)]">
                  Availability Windows & Hospital Locations
                </h3>
                <p className="text-xs text-[var(--color-muted)]">
                  Configure non-contiguous windows (e.g. 10:00–11:00 &amp; 11:30–13:00), separate In-person vs Tele-consultation timings, and hospital locations.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => addSlotWindow('In-person')}
                  className="btn-outline px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Plus size={13} /> In-Hospital Window
                </button>
                <button
                  type="button"
                  onClick={() => addSlotWindow('Tele-consultation')}
                  className="btn-outline px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Plus size={13} /> Telecalling Window
                </button>
              </div>
            </div>

            <div className="space-y-3">
              {prefs.slotWindows.map((win) => (
                <div
                  key={win.id}
                  className="p-4 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] space-y-3"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
                    <div>
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1">
                        Slot Type
                      </label>
                      <select
                        value={win.slotType}
                        onChange={(e) => {
                          const nextType = e.target.value as ConsultationSlotType;
                          updateSlotWindow(win.id, {
                            slotType: nextType,
                            locationName:
                              nextType === 'Tele-consultation'
                                ? 'Tele-consultation (Remote PSTN / Video)'
                                : DEFAULT_HOSPITAL_LOCATIONS[0],
                          });
                        }}
                        className="w-full p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs font-semibold"
                      >
                        <option value="In-person">In-person (Hospital)</option>
                        <option value="Tele-consultation">Tele-consultation (Telecalling)</option>
                      </select>
                    </div>

                    <div>
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1">
                        Start Time
                      </label>
                      <input
                        type="time"
                        value={win.startTime}
                        onChange={(e) => updateSlotWindow(win.id, { startTime: e.target.value })}
                        className="w-full p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs font-semibold"
                      />
                    </div>

                    <div>
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1">
                        End Time
                      </label>
                      <input
                        type="time"
                        value={win.endTime}
                        onChange={(e) => updateSlotWindow(win.id, { endTime: e.target.value })}
                        className="w-full p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs font-semibold"
                      />
                    </div>

                    <div>
                      <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)] block mb-1">
                        Slot Duration (min)
                      </label>
                      <input
                        type="number"
                        min={5}
                        max={120}
                        value={win.durationMinutes}
                        onChange={(e) =>
                          updateSlotWindow(win.id, {
                            durationMinutes: Math.max(5, Math.min(120, Number(e.target.value) || 15)),
                          })
                        }
                        className="w-full p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs font-semibold"
                      />
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="flex-1 min-w-0">
                        <label className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted)] flex items-center gap-1 mb-1">
                          <MapPin size={10} /> Location
                        </label>
                        {win.slotType === 'Tele-consultation' ? (
                          <input
                            type="text"
                            value={win.locationName}
                            readOnly
                            className="w-full p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs text-[var(--color-muted)]"
                          />
                        ) : (
                          <select
                            value={win.locationName}
                            onChange={(e) => updateSlotWindow(win.id, { locationName: e.target.value })}
                            className="w-full p-2.5 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-xs font-semibold"
                          >
                            {DEFAULT_HOSPITAL_LOCATIONS.map(loc => (
                              <option key={loc} value={loc}>{loc}</option>
                            ))}
                          </select>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => removeSlotWindow(win.id)}
                        disabled={prefs.slotWindows.length <= 1}
                        className="p-2.5 rounded-xl border border-[var(--color-line)] text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-40 mt-4"
                        title="Remove availability window"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-3 pt-2">
            <label className="flex items-center justify-between p-4 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] cursor-pointer">
              <div className="flex items-center gap-3">
                <Video size={18} className="text-[var(--color-primary)]" />
                <div>
                  <p className="text-sm font-semibold text-[var(--color-ink)]">Accept Telemedicine Video Consultations</p>
                  <p className="text-xs text-[var(--color-muted)]">Allow patients to book encrypted remote video slots.</p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={prefs.telehealthEnabled}
                onChange={(e) => setPrefs({ ...prefs, telehealthEnabled: e.target.checked })}
                className="w-5 h-5 accent-[var(--color-primary)]"
              />
            </label>

            <label className="flex items-center justify-between p-4 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] cursor-pointer">
              <div className="flex items-center gap-3">
                <Clock size={18} className="text-[var(--color-primary)]" />
                <div>
                  <p className="text-sm font-semibold text-[var(--color-ink)]">Automated Follow-up Reminders</p>
                  <p className="text-xs text-[var(--color-muted)]">Notify assigned patients 24 hours before scheduled follow-up checks.</p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={prefs.autoRemindFollowUps}
                onChange={(e) => setPrefs({ ...prefs, autoRemindFollowUps: e.target.checked })}
                className="w-5 h-5 accent-[var(--color-primary)]"
              />
            </label>
          </div>

          <button type="submit" className="btn-primary px-6 py-3 rounded-xl text-xs font-semibold flex items-center gap-2 min-h-[44px]">
            <Save size={15} /> Save Practice Preferences
          </button>
        </form>
      )}

      {/* TAB 2: SECURITY & PASSWORD */}
      {activeTab === 'security' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form onSubmit={handleUpdatePassword} className="card p-6 sm:p-8 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl shadow-sm space-y-4">
            <h2 className="text-xl font-display font-semibold text-[var(--color-ink)] border-b border-[var(--color-line)] pb-3 flex items-center gap-2">
              <Key size={18} className="text-[var(--color-primary)]" /> Change Login Password
            </h2>
            <div className="space-y-3 text-xs">
              <div>
                <label className="text-[10px] font-semibold uppercase text-[var(--color-muted)] block mb-1">Current Password / Access Code</label>
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full p-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-sm"
                  required
                />
              </div>
              <div>
                <label className="text-[10px] font-semibold uppercase text-[var(--color-muted)] block mb-1">New Password</label>
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full p-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-sm"
                  required
                />
              </div>
              <div>
                <label className="text-[10px] font-semibold uppercase text-[var(--color-muted)] block mb-1">Confirm New Password</label>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full p-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] text-sm"
                  required
                />
              </div>
            </div>
            <button type="submit" className="btn-primary px-5 py-3 rounded-xl text-xs font-semibold flex items-center gap-2 min-h-[44px]">
              <Lock size={15} /> Update Credentials
            </button>
          </form>

          <div className="card p-6 sm:p-8 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl shadow-sm space-y-4">
            <h2 className="text-xl font-display font-semibold text-[var(--color-ink)] border-b border-[var(--color-line)] pb-3 flex items-center gap-2">
              <Shield size={18} className="text-[var(--color-primary)]" /> Clinical Session & MFA Security
            </h2>
            <div className="p-4 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] text-xs space-y-2">
              <p><strong>Account ID:</strong> <span className="font-mono">{activeDoctor.id}</span></p>
              <p><strong>Medical Registration:</strong> <span className="font-mono">{activeDoctor.licenseNumber}</span></p>
              <p><strong>RBAC Authority:</strong> {isSenior ? 'Senior Consultant (Full Sign-off & Supervision)' : 'Junior Resident (Supervised Clinical Access)'}</p>
              <p><strong>Account Status:</strong> <span className="text-emerald-600 font-semibold uppercase">{activeDoctor.status}</span></p>
            </div>
            <label className="flex items-center justify-between p-4 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] cursor-pointer">
              <div className="flex items-center gap-3">
                <Smartphone size={18} className="text-[var(--color-primary)]" />
                <div>
                  <p className="text-sm font-semibold text-[var(--color-ink)]">2-Step OTP Verification</p>
                  <p className="text-xs text-[var(--color-muted)]">Require 6-digit verification code on each doctor portal sign-in.</p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={prefs.requireOtpOnLogin}
                onChange={(e) => {
                  const next = { ...prefs, requireOtpOnLogin: e.target.checked };
                  setPrefs(next);
                  localStorage.setItem(`olmera_doctor_settings_${activeDoctor.id}`, JSON.stringify(next));
                  showToast('success', '2-Step OTP preference updated.');
                }}
                className="w-5 h-5 accent-[var(--color-primary)]"
              />
            </label>
          </div>
        </div>
      )}

      {/* TAB 3: NOTIFICATIONS */}
      {activeTab === 'notifications' && (
        <div className="card p-6 sm:p-8 bg-[var(--color-surface)] border border-[var(--color-line)] rounded-3xl shadow-sm space-y-5">
          <h2 className="text-xl font-display font-semibold text-[var(--color-ink)] border-b border-[var(--color-line)] pb-3">
            Clinical Alert & Supervision Notifications
          </h2>
          <div className="space-y-3">
            {[
              {
                key: 'juniorSubmissionAlerts' as const,
                title: isSenior ? 'Junior Doctor Clinical Submissions' : 'Senior Doctor Review Decisions',
                desc: isSenior
                  ? 'Immediate alert whenever a Junior Doctor submits a prescription or diagnosis for your sign-off.'
                  : 'Notify immediately when your Senior Doctor approves, rejects, or requests modifications.',
              },
              {
                key: 'urgentTelemetryAlerts' as const,
                title: 'Critical Patient Vitals & Escalations',
                desc: 'High-priority alerts for abnormal patient telemetry or STAT specialist escalations.',
              },
              {
                key: 'emailAlerts' as const,
                title: 'Email Clinical Digest',
                desc: 'Receive daily summary of OPD appointments and completed reviews.',
              },
              {
                key: 'smsAlerts' as const,
                title: 'SMS Urgent Triage Alerts',
                desc: 'Receive SMS notifications for urgent trauma or emergency patient handoffs.',
              },
            ].map((item) => (
              <label
                key={item.key}
                className="flex items-center justify-between p-4 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] cursor-pointer"
              >
                <div>
                  <p className="text-sm font-semibold text-[var(--color-ink)]">{item.title}</p>
                  <p className="text-xs text-[var(--color-muted)]">{item.desc}</p>
                </div>
                <input
                  type="checkbox"
                  checked={prefs[item.key]}
                  onChange={(e) => setPrefs({ ...prefs, [item.key]: e.target.checked })}
                  className="w-5 h-5 accent-[var(--color-primary)]"
                />
              </label>
            ))}
          </div>
          <button
            type="button"
            onClick={() => handleSavePreferences()}
            className="btn-primary px-6 py-3 rounded-xl text-xs font-semibold flex items-center gap-2 min-h-[44px]"
          >
            <Save size={15} /> Save Notification Settings
          </button>
        </div>
      )}
    </div>
  );
}
