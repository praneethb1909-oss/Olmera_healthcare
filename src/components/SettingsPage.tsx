import { useState, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { db, isFirebaseConfigured } from '../lib/firebase';
import { doc, getDoc, updateDoc, collection, query, where, getDocs, limit } from 'firebase/firestore';
import { 
  User, Bell, Shield, Globe,
  Save, Mail, Phone,
  CheckCircle2, AlertCircle, Smartphone,
  Key, Lock, Copy, Check, Edit3
} from 'lucide-react';
import { MedicalBackground } from './MedicalBackground';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import { PatientIdBadge } from './common/PatientIdBadge';
import {
  OPEN_PROFILE_EDIT_FLAG,
  PROFILE_UPDATED_EVENT,
  ProfileUpdatedDetail,
  resolveUserPhotoUrl,
} from '../services/storage/avatarUpload';
import {
  getOrAssignPersistentPatientId,
  getPatientIdConfig,
  markPatientIdAccountDeleted,
  previewPatientId,
  savePatientIdConfig,
} from '../services/clinical/patientIdService';

interface SettingsPageProps {
  onNavigate?: (view: string) => void;
}

export function SettingsPage({ onNavigate }: SettingsPageProps = {}) {
  const { user, role } = useAuth();
  const [loading, setLoading] = useState(true);
  const [success, setSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'profile' | 'patient_id' | 'notifications' | 'security'>('profile');
  const [patientIdConfig, setPatientIdConfig] = useState(() => getPatientIdConfig());
  const [assignedPatientId, setAssignedPatientId] = useState<string>('');
  const [savingIdConfig, setSavingIdConfig] = useState(false);
  const [idConfigFeedback, setIdConfigFeedback] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(() =>
    resolveUserPhotoUrl({ userId: user?.uid, authPhotoUrl: user?.photoURL })
  );
  const [avatarFailed, setAvatarFailed] = useState(false);

  // Read-only synced profile state (single source of truth lives in My Profile)
  const [profile, setProfile] = useState({
    name: '',
    email: '',
    phone: '',
    specialty: '',
    experience: '',
    address: '',
    bio: '',
    hospital_name: '',
    age: '',
    date_of_birth: '',
    gender: '',
    blood_group: '',
    emergency_contact_name: '',
    emergency_contact_phone: '',
    allergies: '',
    chronic_conditions: '',
  });

  // Notification Preferences
  const [notifications, setNotifications] = useState({
    email_appointments: true,
    push_reminders: true,
    sms_alerts: false,
    marketing_updates: false,
    critical_alerts: true
  });

  useEffect(() => {
    const loadProfile = async () => {
      if (!user) return;
      try {
        setLoading(true);
        let userData: any = null;
        if (isFirebaseConfigured) {
          if (role === 'doctor') {
            const q = query(collection(db, 'doctors'), where('user_id', '==', user.uid), limit(1));
            const snap = await getDocs(q);
            if (!snap.empty) {
              userData = snap.docs[0].data();
            }
          } else if (role === 'admin') {
            const docSnap = await getDoc(doc(db, 'admins', user.uid));
            if (docSnap.exists()) {
              userData = docSnap.data();
            }
          } else {
            const docSnap = await getDoc(doc(db, 'patients', user.uid));
            if (docSnap.exists()) {
              userData = docSnap.data();
            }
          }
        }

        let localProfile: any = null;
        try {
          const raw = localStorage.getItem(`olmera_profile_${user.uid}`);
          if (raw) localProfile = JSON.parse(raw);
        } catch {
          // ignore
        }

        const merged = { ...(localProfile || {}), ...(userData || {}) };
        const resolvedPhoto = resolveUserPhotoUrl({
          userId: user.uid,
          profilePhotoUrl: userData?.photo_url || localProfile?.photo_url,
          authPhotoUrl: user.photoURL,
        });
        setAvatarUrl(resolvedPhoto);
        setAvatarFailed(false);

        setProfile({
          name: merged.name || merged.full_name || user.displayName || '',
          email: merged.email || user.email || '',
          phone: merged.phone || '',
          specialty: merged.specialty || merged.specialization || '',
          experience: merged.experience || '',
          address: merged.address || '',
          bio: merged.bio || '',
          hospital_name: merged.hospital_name || '',
          age: merged.age !== undefined && merged.age !== null ? String(merged.age) : '',
          date_of_birth: merged.date_of_birth || '',
          gender: merged.gender || '',
          blood_group: merged.blood_group || '',
          emergency_contact_name: merged.emergency_contact_name || '',
          emergency_contact_phone: merged.emergency_contact_phone || '',
          allergies: merged.allergies || '',
          chronic_conditions: merged.chronic_conditions || '',
        });
        if (merged.notification_preferences) {
          setNotifications(merged.notification_preferences);
        }
        if (merged.patient_code) {
          setAssignedPatientId(String(merged.patient_code));
        }
        if (role === 'patient' && user.email) {
          try {
            const rec = await getOrAssignPersistentPatientId({
              uid: user.uid,
              email: user.email,
              fullName: userData?.full_name || userData?.name || user.displayName || user.email.split('@')[0],
            });
            setAssignedPatientId(rec.patientId);
          } catch {
            // ignore offline ID lookup
          }
        }
      } catch (err) {
        console.error('Error loading profile:', err);
        setError('Failed to retrieve profile configuration.');
      } finally {
        setLoading(false);
      }
    };

    loadProfile();
  }, [user, role]);

  useEffect(() => {
    const onProfileUpdated = (e: Event) => {
      const detail = (e as CustomEvent<ProfileUpdatedDetail>).detail;
      if (!detail || !user?.uid || detail.userId !== user.uid) return;
      if (detail.photoUrl !== undefined) {
        setAvatarUrl(detail.photoUrl || null);
        setAvatarFailed(false);
      }
      if (detail.fullName) {
        setProfile((prev) => ({ ...prev, name: detail.fullName! }));
      }
    };
    window.addEventListener(PROFILE_UPDATED_EVENT, onProfileUpdated);
    return () => window.removeEventListener(PROFILE_UPDATED_EVENT, onProfileUpdated);
  }, [user?.uid]);

  const handleCopyField = async (label: string, value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(label);
      setTimeout(() => setCopiedField((curr) => (curr === label ? null : curr)), 1800);
    } catch {
      setError('Clipboard copy was blocked by your browser.');
    }
  };

  const handleRedirectToProfileEdit = () => {
    try {
      sessionStorage.setItem(OPEN_PROFILE_EDIT_FLAG, '1');
    } catch {
      // ignore storage errors
    }
    const targetView = role === 'doctor' ? 'doctor-profile' : 'patient-profile';
    if (onNavigate) {
      onNavigate(targetView);
    } else if (typeof window !== 'undefined' && (window as any).setView) {
      (window as any).setView(targetView);
    }
  };

  const handleUpdateNotifications = async (key: string, value: boolean) => {
    const updated = { ...notifications, [key]: value };
    setNotifications(updated);

    if (!user) return;
    try {
      let docRef: any = null;
      if (role === 'doctor') {
        const q = query(collection(db, 'doctors'), where('user_id', '==', user.uid), limit(1));
        const snap = await getDocs(q);
        if (!snap.empty) docRef = snap.docs[0].ref;
      } else if (role === 'admin') {
        docRef = doc(db, 'admins', user.uid);
      } else {
        docRef = doc(db, 'patients', user.uid);
      }

      if (docRef) {
        await updateDoc(docRef, {
          notification_preferences: updated,
          updated_at: new Date().toISOString()
        });
      }
    } catch (err) {
      console.error('Error updating notification preferences:', err);
    }
  };

  if (loading) {
    return (
      <MedicareWaveLoader 
        variant="card" 
        text="Synchronizing System Settings..." 
        subtitle="Loading preferences, security protocols, and device integrations"
        className="my-12 min-h-[360px]"
      />
    );
  }

  return (
    <div className="space-y-8 animate-fadeIn relative pb-12">
      <MedicalBackground />
      
      <div className="relative z-10">
        <h1 className="text-3xl font-black text-slate-900 dark:text-white tracking-tight mb-2">
          System <span className="text-[var(--color-primary)]">Configurations</span>
        </h1>
        <p className="text-slate-500 dark:text-slate-400 font-medium">Manage your personal profile, notification preferences, and security protocols.</p>
      </div>

      <div className="flex flex-col lg:flex-row gap-8 relative z-10">
        {/* Navigation Sidebar */}
        <div className="lg:w-72 space-y-2">
          {[
            { id: 'profile', label: 'Clinical Profile', icon: User },
            { id: 'patient_id', label: 'Patient ID System', icon: Key },
            { id: 'notifications', label: 'Alert Protocols', icon: Bell },
            { id: 'security', label: 'Vault Security', icon: Shield }
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`w-full flex items-center gap-3 px-6 py-4 rounded-2xl font-black uppercase tracking-widest text-[10px] transition-all ${
                activeTab === tab.id 
                ? 'bg-[var(--color-primary)] text-white shadow-lg translate-x-2' 
                : 'bg-[var(--color-surface)] text-[var(--color-muted)] hover:text-[var(--color-primary)] hover:bg-[var(--color-surface-subtle)]'
              }`}
            >
              <tab.icon size={18} />
              {tab.label}
            </button>
          ))}
        </div>

        {/* Main Content Area */}
        <div className="flex-1">
          {activeTab === 'profile' && (
            <div className="card p-6 sm:p-8 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6 pb-6 border-b border-[var(--color-line)]">
                <div className="flex flex-col sm:flex-row items-center gap-6">
                  <div className="w-24 h-24 sm:w-28 sm:h-28 bg-[var(--color-primary-subtle)] rounded-[2rem] flex items-center justify-center text-[var(--color-primary)] overflow-hidden border-2 border-[var(--color-line)] shadow-sm shrink-0">
                    {avatarUrl && !avatarFailed ? (
                      <img
                        src={avatarUrl}
                        alt={profile.name || 'Profile'}
                        className="w-full h-full object-cover"
                        onError={() => setAvatarFailed(true)}
                      />
                    ) : (
                      <User size={48} aria-hidden="true" />
                    )}
                  </div>
                  <div className="text-center sm:text-left space-y-1">
                    <h3 className="text-2xl font-display font-semibold text-[var(--color-ink)] tracking-tight">
                      {profile.name || 'Olmera Member'}
                    </h3>
                    <p className="text-xs font-semibold text-[var(--color-primary)] uppercase tracking-widest">
                      {role} Access Level
                    </p>
                    <p className="text-xs text-[var(--color-muted)] flex items-center justify-center sm:justify-start gap-1.5">
                      <Globe size={13} /> Regional Node: South India
                    </p>
                    {role !== 'doctor' && assignedPatientId && (
                      <div className="pt-2">
                        <PatientIdBadge patientId={assignedPatientId} label="Patient ID" />
                      </div>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleRedirectToProfileEdit}
                  className="btn-primary px-5 py-3 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 min-h-[44px] self-center sm:self-start shrink-0"
                >
                  <Edit3 size={16} />
                  <span>Edit Profile</span>
                </button>
              </div>

              <div className="px-4 py-3 rounded-xl bg-[var(--color-primary-subtle)]/60 border border-[var(--color-line)] text-xs text-[var(--color-muted)]">
                Profile details and your profile picture are <strong className="text-[var(--color-ink)]">read-only</strong> here to keep a single source of truth. Click <strong className="text-[var(--color-ink)]">Edit Profile</strong> above to make changes in your dedicated profile page.
              </div>

              {error && (
                <div role="alert" className="px-4 py-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
                  <AlertCircle size={15} /> {error}
                </div>
              )}

              {success && (
                <div role="status" className="px-4 py-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs flex items-center gap-2">
                  <CheckCircle2 size={15} /> {success}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {[
                  { label: 'Full Name', value: profile.name },
                  { label: 'Contact Email', value: profile.email },
                  { label: 'Phone Number', value: profile.phone },
                  ...(role !== 'doctor'
                    ? [
                        { label: 'Patient Age', value: profile.age ? `${profile.age} years` : '' },
                        { label: 'Date of Birth', value: profile.date_of_birth },
                        { label: 'Gender', value: profile.gender },
                        { label: 'Blood Group', value: profile.blood_group },
                        {
                          label: 'Emergency Contact',
                          value: [profile.emergency_contact_name, profile.emergency_contact_phone]
                            .filter(Boolean)
                            .join(' • '),
                        },
                        { label: 'Known Allergies', value: profile.allergies },
                        { label: 'Medical Conditions', value: profile.chronic_conditions },
                      ]
                    : [{ label: 'Specialization', value: profile.specialty }]),
                  { label: 'Address', value: profile.address },
                  ...(role === 'doctor' ? [{ label: 'Professional Bio', value: profile.bio }] : []),
                ].map((field) => (
                  <div
                    key={field.label}
                    className="p-4 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)] flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold uppercase tracking-widest text-[var(--color-muted)]">
                        {field.label}
                      </p>
                      <p className="text-sm font-medium text-[var(--color-ink)] mt-1 break-words">
                        {field.value || 'Not provided'}
                      </p>
                    </div>
                    {field.value && (
                      <button
                        type="button"
                        onClick={() => handleCopyField(field.label, field.value)}
                        aria-label={`Copy ${field.label}`}
                        title={`Copy ${field.label}`}
                        className="min-w-[40px] min-h-[40px] rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-muted)] hover:text-[var(--color-primary)] hover:border-[var(--color-primary)] inline-flex items-center justify-center shrink-0 transition-colors"
                      >
                        {copiedField === field.label ? (
                          <Check size={15} className="text-emerald-600" />
                        ) : (
                          <Copy size={15} />
                        )}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'patient_id' && (
            <div className="card p-8 space-y-6">
              <div className="space-y-1 border-b border-[var(--color-line)] pb-4">
                <h3 className="text-xl font-display font-semibold text-[var(--color-ink)]">
                  Automatic Patient ID Configuration
                </h3>
                <p className="text-xs sm:text-sm text-[var(--color-muted)]">
                  Every patient receives a globally unique ID using the first 3 letters of their name followed by unique numeric digits. IDs stay permanently bound to the individual even if an account is deleted and later re-registered.
                </p>
              </div>

              {assignedPatientId && (
                <div className="p-4 rounded-2xl bg-[var(--color-primary-subtle)]/60 border border-[var(--color-line)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-[var(--color-ink)]">Your Persistent Patient ID</p>
                    <p className="text-[11px] text-[var(--color-muted)]">
                      Use this ID when starting a Care Team Chat or sharing records with your hospital.
                    </p>
                  </div>
                  <PatientIdBadge patientId={assignedPatientId} label="Patient ID" />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-4 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--color-ink)]">Auto-Generate on Sign-Up</span>
                    <input
                      type="checkbox"
                      aria-label="Enable automatic Patient ID generation"
                      checked={patientIdConfig.autoGenerate}
                      onChange={(e) =>
                        setPatientIdConfig((prev) => ({ ...prev, autoGenerate: e.target.checked }))
                      }
                      className="w-5 h-5 accent-[var(--color-primary)] cursor-pointer"
                    />
                  </div>
                  <p className="text-[11px] text-[var(--color-muted)]">
                    Automatically assigns a unique ID when a new patient registers or signs in without one.
                  </p>
                </div>

                <div className="p-4 rounded-2xl bg-[var(--color-bg)] border border-[var(--color-line)] space-y-2">
                  <label htmlFor="patient-id-digits" className="text-xs font-semibold text-[var(--color-ink)] block">
                    Numeric Sequence Length (4–10 digits)
                  </label>
                  <select
                    id="patient-id-digits"
                    value={patientIdConfig.numericLength}
                    onChange={(e) =>
                      setPatientIdConfig((prev) => ({ ...prev, numericLength: Number(e.target.value) }))
                    }
                    className="w-full min-h-[42px] px-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-sm text-[var(--color-ink)]"
                  >
                    {[4, 5, 6, 7, 8, 9, 10].map((n) => (
                      <option key={n} value={n}>
                        {n} digits
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                    Live Format Preview
                  </p>
                  <p className="font-mono text-lg font-semibold text-[var(--color-primary)] tracking-wider mt-0.5">
                    {previewPatientId(profile.name || user?.displayName || 'Praneeth', patientIdConfig.numericLength)}
                  </p>
                  <p className="text-[11px] text-[var(--color-muted)] mt-0.5">
                    First 3 letters of name + {patientIdConfig.numericLength} unique numeric digits.
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs font-semibold whitespace-nowrap">
                  <CheckCircle2 size={14} /> Retained after deletion
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                {idConfigFeedback ? (
                  <p role="status" className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    {idConfigFeedback}
                  </p>
                ) : (
                  <span />
                )}
                <button
                  type="button"
                  disabled={savingIdConfig}
                  onClick={async () => {
                    setSavingIdConfig(true);
                    setIdConfigFeedback(null);
                    try {
                      const saved = await savePatientIdConfig(patientIdConfig);
                      setPatientIdConfig(saved);
                      setIdConfigFeedback('Patient ID settings saved.');
                      setTimeout(() => setIdConfigFeedback(null), 3500);
                    } finally {
                      setSavingIdConfig(false);
                    }
                  }}
                  className="btn-primary px-6 py-2.5 text-xs font-semibold inline-flex items-center gap-2 min-h-[44px]"
                >
                  <Save size={15} />
                  <span>{savingIdConfig ? 'Saving...' : 'Save ID Settings'}</span>
                </button>
              </div>
            </div>
          )}

          {activeTab === 'notifications' && (
            <div className="card p-8">
              <div className="mb-8">
                <h3 className="text-xl font-black text-slate-900 dark:text-white tracking-tight">Alert Protocols</h3>
                <p className="text-sm text-slate-500 font-medium mt-1">Configure how the system communicates critical clinical updates.</p>
              </div>

              <div className="space-y-4">
                {[
                  { id: 'email_appointments', label: 'Clinical Appointment Summaries', desc: 'Receive detailed daily schedule via email.', icon: Mail },
                  { id: 'push_reminders', label: 'Real-time Push Reminders', desc: 'Instant notifications for immediate clinical actions.', icon: Smartphone },
                  { id: 'sms_alerts', label: 'Emergency SMS Alerts', desc: 'Direct mobile messaging for high-priority events.', icon: Phone },
                  { id: 'critical_alerts', label: 'System Health & Security', desc: 'Mandatory alerts for vault and account integrity.', icon: Shield }
                ].map((item) => (
                  <div key={item.id} className="flex items-center justify-between p-6 bg-slate-50 dark:bg-slate-800/50 rounded-3xl border border-slate-100 dark:border-slate-800 hover:border-[var(--color-primary)] transition-all group">
                    <div className="flex items-start gap-4">
                      <div className="p-3 bg-[var(--color-surface)] rounded-2xl text-[var(--color-muted)] group-hover:text-[var(--color-primary)] transition-colors shadow-sm">
                        <item.icon size={20} />
                      </div>
                      <div>
                        <p className="text-sm font-black text-slate-900 dark:text-white tracking-tight">{item.label}</p>
                        <p className="text-xs font-medium text-slate-500 mt-0.5">{item.desc}</p>
                      </div>
                    </div>
                    <button 
                      onClick={() => handleUpdateNotifications(item.id, !notifications[item.id as keyof typeof notifications])}
                      className={`relative inline-flex h-7 w-12 items-center rounded-full transition-all focus:outline-none ${
                        notifications[item.id as keyof typeof notifications] ? 'bg-[var(--color-primary)]' : 'bg-slate-300'
                      }`}
                    >
                      <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-all shadow-md ${
                        notifications[item.id as keyof typeof notifications] ? 'translate-x-6' : 'translate-x-1'
                      }`} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'security' && (
            <div className="card p-8">
              <div className="mb-8">
                <h3 className="text-xl font-black text-slate-900 dark:text-white tracking-tight">Vault Security</h3>
                <p className="text-sm text-slate-500 font-medium mt-1">Update authentication credentials and manage session integrity.</p>
              </div>

              <div className="space-y-6">
                <div className="p-6 bg-slate-50 dark:bg-slate-800/50 rounded-3xl border border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-4 mb-6">
                    <div className="p-3 bg-[var(--color-surface-subtle)] text-[var(--color-primary)] rounded-2xl">
                      <Lock size={20} />
                    </div>
                    <div>
                      <h4 className="font-black text-slate-900 dark:text-white uppercase tracking-widest text-[10px]">Update Passcode</h4>
                      <p className="text-xs text-slate-500 font-medium">Ensure your passcode is complex and rotating regularly.</p>
                    </div>
                  </div>
                  <div className="space-y-4">
                    <div className="relative">
                      <Key className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={18} />
                      <input type="password" placeholder="Current Secret Key" className="input-field pl-12 py-4 text-sm" />
                    </div>
                    <div className="relative">
                      <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={18} />
                      <input type="password" placeholder="New Master Key" className="input-field pl-12 py-4 text-sm" />
                    </div>
                    <button className="btn-primary w-full py-4 rounded-2xl font-black uppercase tracking-widest text-[10px] shadow-lg">
                      Rotate Access Credentials
                    </button>
                  </div>
                </div>

                <div className="p-6 border border-red-100 dark:border-red-900/20 bg-red-50/20 dark:bg-red-900/5 rounded-3xl">
                  <h4 className="font-black text-red-600 uppercase tracking-widest text-[10px] mb-2">Critical Actions</h4>
                  <p className="text-xs text-slate-500 font-medium mb-4">Requesting vault decommissioning will purge all local data access.</p>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!user?.email) return;
                      const ok = window.confirm(
                        'Deactivating your account preserves your permanent Patient ID so that if you re-register later with the same email, your exact same ID is restored. Continue?'
                      );
                      if (!ok) return;
                      const rec = await markPatientIdAccountDeleted(user.email);
                      setSuccess(
                        rec
                          ? `Account marked deactivated. Your Patient ID (${rec.patientId}) is permanently reserved if you return.`
                          : 'Account deactivation requested.'
                      );
                    }}
                    className="text-red-600 text-[10px] font-black uppercase tracking-widest hover:underline"
                  >
                    Deactivate System Access
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
