import { useState, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { db } from '../lib/firebase';
import { doc, getDoc, updateDoc, collection, query, where, getDocs, limit } from 'firebase/firestore';
import { 
  User, Bell, Shield, Globe, Moon, Sun, 
  Save, Camera, Mail, Phone, MapPin, 
  CheckCircle2, AlertCircle, Smartphone, Eye, 
  EyeOff, Key, Lock, Briefcase
} from 'lucide-react';
import { MedicalBackground } from './MedicalBackground';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import { IndianPhoneInput } from './common/IndianPhoneInput';
import { PatientIdBadge } from './common/PatientIdBadge';
import {
  getOrAssignPersistentPatientId,
  getPatientIdConfig,
  markPatientIdAccountDeleted,
  previewPatientId,
  savePatientIdConfig,
} from '../services/clinical/patientIdService';

export function SettingsPage() {
  const { user, role } = useAuth();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'profile' | 'patient_id' | 'notifications' | 'security'>('profile');
  const [patientIdConfig, setPatientIdConfig] = useState(() => getPatientIdConfig());
  const [assignedPatientId, setAssignedPatientId] = useState<string>('');
  const [savingIdConfig, setSavingIdConfig] = useState(false);
  const [idConfigFeedback, setIdConfigFeedback] = useState<string | null>(null);

  // Profile State
  const [profile, setProfile] = useState({
    name: '',
    email: '',
    phone: '',
    specialty: '',
    experience: '',
    address: '',
    bio: '',
    hospital_name: ''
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
        let docRef: any = null;

        if (role === 'doctor') {
          const q = query(collection(db, 'doctors'), where('user_id', '==', user.uid), limit(1));
          const snap = await getDocs(q);
          if (!snap.empty) {
            userData = snap.docs[0].data();
            docRef = snap.docs[0].ref;
          }
        } else if (role === 'admin') {
          const docSnap = await getDoc(doc(db, 'admins', user.uid));
          if (docSnap.exists()) {
            userData = docSnap.data();
            docRef = docSnap.ref;
          }
        } else {
          const docSnap = await getDoc(doc(db, 'patients', user.uid));
          if (docSnap.exists()) {
            userData = docSnap.data();
            docRef = docSnap.ref;
          }
        }

        if (userData) {
          setProfile({
            name: userData.name || userData.full_name || '',
            email: userData.email || '',
            phone: userData.phone || '',
            specialty: userData.specialty || '',
            experience: userData.experience || '',
            address: userData.address || '',
            bio: userData.bio || '',
            hospital_name: userData.hospital_name || ''
          });
          if (userData.notification_preferences) {
            setNotifications(userData.notification_preferences);
          }
          if (userData.patient_code) {
            setAssignedPatientId(String(userData.patient_code));
          }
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

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    try {
      setSaving(true);
      setError(null);
      setSuccess(null);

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
          ...profile,
          updated_at: new Date().toISOString()
        });
        setSuccess('Profile synchronized successfully.');
        setTimeout(() => setSuccess(null), 3000);
      }
    } catch (err) {
      console.error('Error saving profile:', err);
      setError('Failed to persist profile modifications.');
    } finally {
      setSaving(false);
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
            <div className="card p-8">
              <div className="flex flex-col sm:flex-row items-center gap-8 mb-10 pb-10 border-b border-slate-100 dark:border-slate-800">
                <div className="relative group">
                  <div className="w-32 h-32 bg-slate-100 dark:bg-slate-800 rounded-[2.5rem] flex items-center justify-center text-slate-300 overflow-hidden border-4 border-white dark:border-slate-900 shadow-xl">
                    <User size={64} />
                  </div>
                  <button className="absolute -bottom-2 -right-2 p-3 bg-[var(--color-primary)] text-white rounded-2xl shadow-lg hover:scale-110 transition-transform">
                    <Camera size={18} />
                  </button>
                </div>
                <div className="text-center sm:text-left">
                  <h3 className="text-2xl font-black text-slate-900 dark:text-white tracking-tight">{profile.name || 'Olmera Member'}</h3>
                  <p className="text-sm font-bold text-[var(--color-primary)] uppercase tracking-widest mt-1">{role} Access Level</p>
                  <p className="text-xs font-medium text-slate-400 mt-2 flex items-center justify-center sm:justify-start gap-2">
                    <Globe size={14} /> Regional Node: South India
                  </p>
                </div>
              </div>

              <form onSubmit={handleSaveProfile} className="space-y-8">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-1">Full Name</label>
                    <div className="relative">
                      <User className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={18} />
                      <input 
                        type="text" 
                        value={profile.name}
                        onChange={e => setProfile({...profile, name: e.target.value})}
                        className="input-field pl-12 py-4"
                        placeholder="Clinical Name"
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-1">Contact Email</label>
                    <div className="relative">
                      <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={18} />
                      <input 
                        type="email" 
                        value={profile.email}
                        className="input-field pl-12 py-4 bg-slate-50/50 cursor-not-allowed"
                        disabled
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-1">Direct Line (India +91)</label>
                    <IndianPhoneInput
                      value={profile.phone}
                      onChange={val => setProfile({ ...profile, phone: val })}
                      placeholder="98765 43210"
                      inputClassName="py-3.5"
                    />
                  </div>
                  {role === 'doctor' && (
                    <div className="space-y-2">
                      <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-1">Specialization</label>
                      <div className="relative">
                        <Briefcase className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-300" size={18} />
                        <input 
                          type="text" 
                          value={profile.specialty}
                          onChange={e => setProfile({...profile, specialty: e.target.value})}
                          className="input-field pl-12 py-4"
                          placeholder="e.g. Cardiology"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-1">Professional Bio</label>
                  <textarea 
                    value={profile.bio}
                    onChange={e => setProfile({...profile, bio: e.target.value})}
                    className="input-field py-4 min-h-[120px] resize-none"
                    placeholder="Brief professional summary..."
                  />
                </div>

                <div className="flex flex-col sm:flex-row items-center justify-between gap-6 pt-8 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-3">
                    {success && (
                      <div className="flex items-center gap-2 text-emerald-600 font-bold text-xs animate-fadeIn">
                        <CheckCircle2 size={16} /> {success}
                      </div>
                    )}
                    {error && (
                      <div className="flex items-center gap-2 text-red-600 font-bold text-xs animate-fadeIn">
                        <AlertCircle size={16} /> {error}
                      </div>
                    )}
                  </div>
                  <button 
                    type="submit"
                    disabled={saving}
                    className="btn-primary px-10 py-4 rounded-2xl font-black uppercase tracking-widest text-xs shadow-xl flex items-center gap-3 active:scale-95 transition-all disabled:opacity-50"
                  >
                    {saving ? (
                      <MedicareWaveLoader variant="button" text="Synchronizing..." />
                    ) : (
                      <>
                        <Save size={18} />
                        <span>Synchronize Profile</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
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
