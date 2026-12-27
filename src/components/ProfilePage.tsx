import React, { useState, useEffect, useCallback, useRef } from 'react';
import { auth, db, isFirebaseConfigured } from '../lib/firebase';
import { sendPasswordResetEmail } from 'firebase/auth';
import { doc, getDoc, setDoc, collection, getDocs, query, where, limit } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import {
  User,
  Mail,
  Phone,
  MapPin,
  Building2,
  Save,
  UserCircle,
  Edit3,
  Camera,
  AlertCircle,
  CheckCircle2,
  Trash2,
  Calendar,
  HeartPulse,
  Copy,
  Check,
  ShieldCheck,
} from 'lucide-react';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import {
  ALLOWED_AVATAR_TYPES,
  OPEN_PROFILE_EDIT_FLAG,
  emitProfileUpdated,
  resolveUserPhotoUrl,
  uploadAndPersistAvatar,
  validateAvatarFile,
} from '../services/storage/avatarUpload';
import { PatientIdBadge } from './common/PatientIdBadge';
import { getOrAssignPersistentPatientId } from '../services/clinical/patientIdService';

function calculateAgeFromDob(dob: string): string {
  if (!dob) return '';
  const birth = new Date(dob);
  if (Number.isNaN(birth.getTime())) return '';
  const today = new Date();
  let years = today.getFullYear() - birth.getFullYear();
  const monthDiff = today.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
    years -= 1;
  }
  return years >= 0 && years <= 130 ? String(years) : '';
}

function readLocalProfile(uid: string): Record<string, any> | null {
  try {
    const raw = localStorage.getItem(`olmera_profile_${uid}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeLocalProfile(uid: string, payload: Record<string, unknown>): void {
  try {
    const existing = readLocalProfile(uid) || {};
    localStorage.setItem(`olmera_profile_${uid}`, JSON.stringify({ ...existing, ...payload }));
  } catch {
    // ignore quota errors
  }
}

/**
 * Doctor documents are stored with their own document IDs and linked to the auth
 * account via `user_id`, so they must be located by query rather than by auth UID.
 */
async function resolveDoctorDocId(uid: string): Promise<string | null> {
  try {
    const snap = await getDocs(query(collection(db, 'doctors'), where('user_id', '==', uid), limit(1)));
    return snap.empty ? null : snap.docs[0].id;
  } catch {
    return null;
  }
}

export function ProfilePage() {
  const { user, role } = useAuth();
  // Resolved Firestore document id for doctor profiles (doctors are keyed by
  // user_id, not by auth UID). Captured during load and reused on save.
  const profileDocIdRef = useRef<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveStageText, setSaveStageText] = useState('Saving...');
  const [profileData, setProfileData] = useState<any>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [pendingAvatarFile, setPendingAvatarFile] = useState<File | null>(null);
  const [pendingAvatarPreview, setPendingAvatarPreview] = useState<string | null>(null);
  const [patientCode, setPatientCode] = useState<string>('');
  const [copiedUid, setCopiedUid] = useState(false);
  const [resettingPw, setResettingPw] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'info' | 'success' | 'error'; text: string } | null>(null);
  const [formData, setFormData] = useState({
    full_name: '',
    email: '',
    phone: '',
    address: '',
    specialization: '', // for doctors
    date_of_birth: '',
    age: '',
    gender: '',
    blood_group: '',
    emergency_contact_name: '',
    emergency_contact_phone: '',
    allergies: '',
    chronic_conditions: '',
  });

  // Open straight in edit mode when redirected from System Configurations or Ask Olmera AI
  useEffect(() => {
    try {
      if (sessionStorage.getItem(OPEN_PROFILE_EDIT_FLAG) === '1') {
        sessionStorage.removeItem(OPEN_PROFILE_EDIT_FLAG);
        setIsEditing(true);
      }
    } catch {
      // ignore storage access issues
    }
  }, []);

  const populateForm = useCallback((data: any, fallbackEmail?: string | null) => {
    const dob = String(data?.date_of_birth || '');
    const storedAge = data?.age !== undefined && data?.age !== null && String(data.age).trim() !== ''
      ? String(data.age)
      : calculateAgeFromDob(dob);
    setFormData({
      full_name: data?.full_name || data?.name || '',
      email: data?.email || fallbackEmail || '',
      phone: data?.phone || '',
      address: data?.address || '',
      specialization: data?.specialization || '',
      date_of_birth: dob,
      age: storedAge,
      gender: String(data?.gender || ''),
      blood_group: String(data?.blood_group || ''),
      emergency_contact_name: String(data?.emergency_contact_name || ''),
      emergency_contact_phone: String(data?.emergency_contact_phone || ''),
      allergies: String(data?.allergies || ''),
      chronic_conditions: String(data?.chronic_conditions || ''),
    });
  }, []);

  const loadProfile = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      const localCache = readLocalProfile(user.uid);
      if (role === 'admin') {
        const photoUrl = resolveUserPhotoUrl({
          userId: user.uid,
          profilePhotoUrl: localCache?.photo_url,
          authPhotoUrl: user.photoURL,
        });
        const merged = {
          ...(localCache || {}),
          full_name: localCache?.full_name || user.displayName || user.email?.split('@')[0] || '',
          email: user.email || '',
          photo_url: photoUrl,
        };
        setProfileData(merged);
        populateForm(merged, user.email);
        return;
      }

      const collectionName = role === 'doctor' ? 'doctors' : 'patients';
      let remoteData: any = null;
      if (isFirebaseConfigured) {
        if (role === 'doctor') {
          // Doctor documents use their own IDs and are linked via `user_id`.
          const snap = await getDocs(query(collection(db, 'doctors'), where('user_id', '==', user.uid), limit(1)));
          if (!snap.empty) {
            profileDocIdRef.current = snap.docs[0].id;
            remoteData = snap.docs[0].data();
          }
        } else {
          const docSnap = await getDoc(doc(db, collectionName, user.uid));
          if (docSnap.exists()) remoteData = docSnap.data();
        }
      }

      const mergedData = { ...(localCache || {}), ...(remoteData || {}) };
      const photoUrl = resolveUserPhotoUrl({
        userId: user.uid,
        profilePhotoUrl: remoteData?.photo_url || localCache?.photo_url,
        authPhotoUrl: user.photoURL,
      });

      const finalProfile = {
        ...mergedData,
        full_name: mergedData.full_name || mergedData.name || user.displayName || user.email?.split('@')[0] || '',
        email: mergedData.email || user.email || '',
        photo_url: photoUrl,
      };
      setProfileData(finalProfile);
      populateForm(finalProfile, user.email);

      if (photoUrl) {
        try {
          localStorage.setItem(`olmera_avatar_${user.uid}`, photoUrl);
        } catch {
          // ignore
        }
      }

      if (role !== 'doctor' && user.email) {
        if (finalProfile.patient_code) {
          setPatientCode(String(finalProfile.patient_code));
        } else {
          getOrAssignPersistentPatientId({
            uid: user.uid,
            email: user.email,
            fullName: finalProfile.full_name || user.email.split('@')[0],
          })
            .then((rec) => setPatientCode(rec.patientId))
            .catch(() => {});
        }
      }
    } catch (err) {
      console.error('Error loading profile:', err);
    } finally {
      setLoading(false);
    }
  }, [user, role, populateForm]);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);


  useEffect(() => {
    return () => {
      if (pendingAvatarPreview) {
        URL.revokeObjectURL(pendingAvatarPreview);
      }
    };
  }, [pendingAvatarPreview]);

  const clearPendingAvatar = () => {
    if (pendingAvatarPreview) {
      URL.revokeObjectURL(pendingAvatarPreview);
    }
    setPendingAvatarFile(null);
    setPendingAvatarPreview(null);
  };

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';

    // Strict guard: never stage or upload unless edit mode is active
    if (!isEditing) {
      setFeedback({ type: 'error', text: 'Click "Edit Profile" before changing your profile picture.' });
      return;
    }

    const validation = validateAvatarFile(file, {
      isEditing,
      userId: user?.uid,
    });
    if (!validation.valid) {
      setFeedback({ type: 'error', text: validation.error });
      return;
    }

    if (pendingAvatarPreview) {
      URL.revokeObjectURL(pendingAvatarPreview);
    }
    const previewUrl = URL.createObjectURL(file!);
    setPendingAvatarFile(file!);
    setPendingAvatarPreview(previewUrl);
    setFeedback({ type: 'info', text: 'Preview ready. Click "Save Changes" to upload and save your photo.' });
  };

  const handleCancelEdit = () => {
    clearPendingAvatar();
    setFeedback(null);
    setIsEditing(false);
    if (profileData) {
      populateForm(profileData, user?.email);
    }
  };

  const handlePasswordReset = async () => {
    if (!user?.email) return;
    setResettingPw(true);
    try {
      if (isFirebaseConfigured && auth.currentUser) {
        await sendPasswordResetEmail(auth, user.email);
        setFeedback({ type: 'success', text: `Password reset link sent to ${user.email}.` });
      } else {
        setFeedback({ type: 'info', text: 'Password reset emails require active Firebase Auth configuration.' });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to send password reset email.',
      });
    } finally {
      setResettingPw(false);
    }
  };

  const handleCopyUserId = async () => {
    if (!user?.uid) return;
    try {
      await navigator.clipboard.writeText(user.uid);
      setCopiedUid(true);
      setTimeout(() => setCopiedUid(false), 1800);
    } catch {
      setFeedback({ type: 'error', text: 'Clipboard copy was blocked by your browser.' });
    }
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setFeedback({ type: 'error', text: 'You must be signed in to update your profile.' });
      return;
    }
    if (!isEditing) {
      setFeedback({ type: 'error', text: 'Activate Edit Profile before saving changes.' });
      return;
    }

    const numericAge = formData.age.trim() ? Number(formData.age.trim()) : null;
    if (numericAge !== null && (!Number.isFinite(numericAge) || numericAge < 0 || numericAge > 130)) {
      setFeedback({ type: 'error', text: 'Please enter a valid patient age between 0 and 130.' });
      return;
    }

    setSaving(true);
    setFeedback(null);
    setSaveStageText(pendingAvatarFile ? 'Uploading photo...' : 'Saving...');

    try {
      const collectionName = role === 'doctor' ? 'doctors' : 'patients';
      // Doctors are stored under their own document id (linked by user_id). Resolve
      // it before saving so we never write to an incorrect path or create a
      // duplicate doctor record keyed by the auth UID.
      let firestoreDocId = user.uid;
      if (role === 'doctor') {
        const resolved = profileDocIdRef.current || (await resolveDoctorDocId(user.uid));
        if (!resolved) {
          throw new Error(
            'Could not locate your doctor profile record. Please refresh the page and try again.'
          );
        }
        firestoreDocId = resolved;
      }
      const updatePayload: Record<string, unknown> = {
        phone: formData.phone.trim(),
        address: formData.address.trim(),
        email: formData.email.trim(),
        specialization: formData.specialization.trim(),
        date_of_birth: formData.date_of_birth,
        age: numericAge !== null ? Math.round(numericAge) : '',
        gender: formData.gender,
        blood_group: formData.blood_group,
        emergency_contact_name: formData.emergency_contact_name.trim(),
        emergency_contact_phone: formData.emergency_contact_phone.trim(),
        allergies: formData.allergies.trim(),
        chronic_conditions: formData.chronic_conditions.trim(),
        updated_at: new Date().toISOString(),
      };

      if (role === 'doctor') {
        updatePayload.name = formData.full_name.trim();
      } else {
        updatePayload.full_name = formData.full_name.trim();
      }

      const hadPendingAvatar = Boolean(pendingAvatarFile);
      let warning: string | undefined;
      let latestPhotoUrl: string | null = profileData?.photo_url || null;

      if (pendingAvatarFile) {
        const res = await uploadAndPersistAvatar({
          file: pendingAvatarFile,
          userId: user.uid,
          collectionName,
          firestoreDocId,
          isEditing,
          profileFields: updatePayload,
          onStageChange: setSaveStageText,
        });
        warning = res.warning;
        latestPhotoUrl = res.photoUrl;
        setProfileData((prev: any) => ({ ...(prev || {}), ...updatePayload, photo_url: res.photoUrl }));
      } else if (isFirebaseConfigured) {
        await setDoc(doc(db, collectionName, firestoreDocId), updatePayload, { merge: true });
      }

      writeLocalProfile(user.uid, { ...updatePayload, photo_url: latestPhotoUrl });
      emitProfileUpdated({
        userId: user.uid,
        photoUrl: latestPhotoUrl,
        fullName: formData.full_name.trim(),
      });

      clearPendingAvatar();
      setIsEditing(false);
      await loadProfile();
      setFeedback({
        type: 'success',
        text: warning
          ? `Profile saved. ${warning}`
          : hadPendingAvatar
          ? 'Profile and photo uploaded and saved successfully.'
          : 'Profile updated successfully.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update profile. Please try again.';
      console.error('Error updating profile:', err);
      setFeedback({ type: 'error', text: msg });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <MedicareWaveLoader 
        variant="card" 
        text="Loading Clinical Profile..." 
        subtitle="Retrieving verified identity, contact credentials, and health history"
        className="my-12 min-h-[320px]"
      />
    );
  }

  return (
    <div className="max-w-4xl mx-auto animate-fadeIn">
      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className={`mb-5 px-4 py-3 rounded-2xl border text-xs sm:text-sm font-medium flex items-center gap-2.5 ${
            feedback.type === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200'
              : feedback.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
              : 'bg-[var(--color-primary-subtle)] border-[var(--color-line)] text-[var(--color-primary)]'
          }`}
        >
          {feedback.type === 'error' ? <AlertCircle size={16} /> : <CheckCircle2 size={16} />}
          <span>{feedback.text}</span>
        </div>
      )}

      <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 mb-8">
        <div className="flex items-center gap-6">
          <div className="relative group">
            <div className={`w-24 h-24 bg-[var(--color-primary-subtle)] rounded-[2rem] flex items-center justify-center text-[var(--color-primary)] overflow-hidden relative border-2 ${pendingAvatarPreview ? 'border-[var(--color-primary)]' : 'border-[var(--color-line)]'}`}>
              {saving && pendingAvatarFile ? (
                <div className="flex flex-col items-center justify-center p-2">
                  <MedicareWaveLoader variant="inline" text="" />
                </div>
              ) : (pendingAvatarPreview || profileData?.photo_url || user?.photoURL) ? (
                <img
                  src={pendingAvatarPreview || profileData?.photo_url || user?.photoURL}
                  alt={formData.full_name || 'Profile'}
                  className="w-full h-full object-cover rounded-[2rem]"
                />
              ) : (
                <UserCircle size={64} />
              )}
            </div>
            {isEditing && (
              <label
                className={`absolute bottom-0 right-0 p-2 bg-[var(--color-surface)] rounded-xl shadow-lg border border-[var(--color-line)] hover:border-[var(--color-primary)] transition-all ${saving ? 'opacity-60 pointer-events-none' : 'cursor-pointer'}`}
                title="Choose profile picture (uploads when you click Save Changes)"
              >
                <Camera size={16} className="text-[var(--color-primary)]" />
                <input
                  type="file"
                  className="hidden"
                  accept={ALLOWED_AVATAR_TYPES.join(',')}
                  onChange={handlePhotoUpload}
                  disabled={!isEditing || saving}
                  aria-label="Choose profile picture"
                />
              </label>
            )}
          </div>
          <div>
            <h1 className="text-3xl font-display font-semibold text-[var(--color-ink)] mb-1 tracking-tight">{formData.full_name || 'My Profile'}</h1>
            <p className="text-[var(--color-muted)] font-semibold uppercase tracking-[0.2em] text-[10px] flex items-center gap-2">
              <span className="w-2 h-2 bg-emerald-500 rounded-full"></span>
              {role} Account
            </p>
            {role !== 'doctor' && patientCode && (
              <div className="mt-3">
                <PatientIdBadge patientId={patientCode} label="Patient ID" />
              </div>
            )}
            {isEditing && pendingAvatarFile && (
              <button
                type="button"
                disabled={saving}
                onClick={clearPendingAvatar}
                className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-rose-600 dark:text-rose-400 hover:underline"
              >
                <Trash2 size={12} /> Discard selected photo
              </button>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => (isEditing ? handleCancelEdit() : setIsEditing(true))}
          className="btn-outline flex items-center gap-2 self-start md:self-center min-h-[44px]"
        >
          {isEditing ? 'Cancel Editing' : <><Edit3 size={18} /> Edit Profile</>}
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
        <div className="md:col-span-2 space-y-8">
          <div className="card p-8">
            <form onSubmit={handleUpdate} className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Full Name</label>
                  <div className="relative">
                    <User className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                    <input
                      type="text"
                      value={formData.full_name}
                      onChange={(e) => setFormData({ ...formData, full_name: e.target.value })}
                      disabled={!isEditing}
                      className="input-field pl-12 disabled:bg-slate-50 dark:disabled:bg-slate-800"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Email Address</label>
                  <div className="relative">
                    <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                    <input
                      type="email"
                      value={formData.email}
                      onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                      disabled={!isEditing}
                      className="input-field pl-12 disabled:bg-slate-50 dark:disabled:bg-slate-800"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Phone Number</label>
                  <div className="relative">
                    <Phone className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                    <input
                      type="text"
                      value={formData.phone}
                      onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                      disabled={!isEditing}
                      className="input-field pl-12 disabled:bg-slate-50 dark:disabled:bg-slate-800"
                      placeholder="+91 XXXX XXX XXX"
                    />
                  </div>
                </div>

                {role !== 'doctor' && (
                  <>
                    <div className="space-y-1">
                      <label htmlFor="patient-dob" className="text-xs font-bold text-[var(--color-muted)] uppercase tracking-wider">Date of Birth</label>
                      <div className="relative">
                        <Calendar className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={18} />
                        <input
                          id="patient-dob"
                          type="date"
                          value={formData.date_of_birth}
                          onChange={(e) => {
                            const dob = e.target.value;
                            const computed = calculateAgeFromDob(dob);
                            setFormData((prev) => ({
                              ...prev,
                              date_of_birth: dob,
                              age: computed || prev.age,
                            }));
                          }}
                          disabled={!isEditing}
                          className="input-field pl-12 disabled:opacity-75"
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="patient-age" className="text-xs font-bold text-[var(--color-muted)] uppercase tracking-wider">Patient Age (Years)</label>
                      <input
                        id="patient-age"
                        type="number"
                        min={0}
                        max={130}
                        value={formData.age}
                        onChange={(e) => setFormData({ ...formData, age: e.target.value })}
                        disabled={!isEditing}
                        placeholder="e.g. 29"
                        className="input-field disabled:opacity-75"
                      />
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="patient-gender" className="text-xs font-bold text-[var(--color-muted)] uppercase tracking-wider">Gender</label>
                      <select
                        id="patient-gender"
                        value={formData.gender}
                        onChange={(e) => setFormData({ ...formData, gender: e.target.value })}
                        disabled={!isEditing}
                        className="input-field disabled:opacity-75"
                      >
                        <option value="">Select gender</option>
                        <option value="Female">Female</option>
                        <option value="Male">Male</option>
                        <option value="Non-binary">Non-binary</option>
                        <option value="Prefer not to say">Prefer not to say</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="patient-blood-group" className="text-xs font-bold text-[var(--color-muted)] uppercase tracking-wider">Blood Group</label>
                      <div className="relative">
                        <HeartPulse className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={18} />
                        <select
                          id="patient-blood-group"
                          value={formData.blood_group}
                          onChange={(e) => setFormData({ ...formData, blood_group: e.target.value })}
                          disabled={!isEditing}
                          className="input-field pl-12 disabled:opacity-75"
                        >
                          <option value="">Unknown / Select</option>
                          {['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((bg) => (
                            <option key={bg} value={bg}>{bg}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="emergency-contact-name" className="text-xs font-bold text-[var(--color-muted)] uppercase tracking-wider">Emergency Contact Name</label>
                      <input
                        id="emergency-contact-name"
                        type="text"
                        value={formData.emergency_contact_name}
                        onChange={(e) => setFormData({ ...formData, emergency_contact_name: e.target.value })}
                        disabled={!isEditing}
                        placeholder="Full name & relationship"
                        className="input-field disabled:opacity-75"
                      />
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="emergency-contact-phone" className="text-xs font-bold text-[var(--color-muted)] uppercase tracking-wider">Emergency Contact Phone</label>
                      <input
                        id="emergency-contact-phone"
                        type="tel"
                        value={formData.emergency_contact_phone}
                        onChange={(e) => setFormData({ ...formData, emergency_contact_phone: e.target.value })}
                        disabled={!isEditing}
                        placeholder="+91 XXXX XXX XXX"
                        className="input-field disabled:opacity-75"
                      />
                    </div>
                  </>
                )}

                {role === 'doctor' && (
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-[var(--color-muted)] uppercase tracking-wider">Specialization</label>
                    <div className="relative">
                      <Building2 className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={18} />
                      <input
                        type="text"
                        value={formData.specialization}
                        onChange={(e) => setFormData({ ...formData, specialization: e.target.value })}
                        disabled={!isEditing}
                        className="input-field pl-12 disabled:opacity-75"
                      />
                    </div>
                  </div>
                )}
              </div>

              {role !== 'doctor' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="space-y-1">
                    <label htmlFor="patient-allergies" className="text-xs font-bold text-[var(--color-muted)] uppercase tracking-wider">Known Allergies</label>
                    <input
                      id="patient-allergies"
                      type="text"
                      value={formData.allergies}
                      onChange={(e) => setFormData({ ...formData, allergies: e.target.value })}
                      disabled={!isEditing}
                      placeholder="e.g. NKDA, Penicillin, Sulfa"
                      className="input-field disabled:opacity-75"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="patient-conditions" className="text-xs font-bold text-[var(--color-muted)] uppercase tracking-wider">Medical Conditions / Notes</label>
                    <input
                      id="patient-conditions"
                      type="text"
                      value={formData.chronic_conditions}
                      onChange={(e) => setFormData({ ...formData, chronic_conditions: e.target.value })}
                      disabled={!isEditing}
                      placeholder="e.g. Hypertension, Type 2 Diabetes"
                      className="input-field disabled:opacity-75"
                    />
                  </div>
                </div>
              )}

              <div className="space-y-1">
                <label className="text-xs font-bold text-[var(--color-muted)] uppercase tracking-wider">Address</label>
                <div className="relative">
                  <MapPin className="absolute left-4 top-4 text-slate-400" size={18} />
                  <textarea
                    value={formData.address}
                    onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                    disabled={!isEditing}
                    rows={4}
                    className="input-field pl-12 pt-4 disabled:bg-slate-50 dark:disabled:bg-slate-800 resize-none"
                    placeholder="Street, City, PIN"
                  ></textarea>
                </div>
              </div>

              {isEditing && (
                <button
                  type="submit"
                  disabled={saving}
                  className="w-full btn-primary py-4 flex items-center justify-center gap-2 min-h-[44px]"
                >
                  {saving ? (
                    <MedicareWaveLoader variant="button" text={saveStageText} />
                  ) : (
                    <><Save size={20} /> {pendingAvatarFile ? 'Save Changes & Upload Photo' : 'Save Changes'}</>
                  )}
                </button>
              )}
            </form>
          </div>
        </div>

        <div className="space-y-6">
          <div className="card p-6 bg-[var(--color-primary)] text-white border border-white/10 shadow-sm space-y-4">
            <div className="flex items-center gap-2.5">
              <ShieldCheck size={20} className="text-[var(--color-mist)]" />
              <h3 className="font-display font-semibold text-xl">Account Security</h3>
            </div>
            <p className="text-[var(--color-mist)] text-sm leading-relaxed">
              Maintain your account security by updating your password regularly.
            </p>
            <button
              type="button"
              disabled={resettingPw}
              onClick={handlePasswordReset}
              className="w-full py-3 bg-white/15 hover:bg-white/25 rounded-xl font-semibold text-sm transition-colors min-h-[44px] disabled:opacity-60"
            >
              {resettingPw ? 'Sending reset link...' : 'Change Password'}
            </button>
          </div>

          <div className="card p-6 border border-[var(--color-line)] bg-[var(--color-surface)]">
            <h3 className="font-display font-semibold text-lg text-[var(--color-ink)] mb-4">System Details</h3>
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-[var(--color-muted)] font-semibold uppercase tracking-wider">User ID</span>
                <button
                  type="button"
                  onClick={handleCopyUserId}
                  className="inline-flex items-center gap-1.5 font-mono text-[var(--color-ink)] hover:text-[var(--color-primary)] transition-colors min-h-[32px]"
                  title="Copy User ID"
                >
                  <span>{user?.uid.slice(0, 10)}...</span>
                  {copiedUid ? <Check size={13} className="text-emerald-500" /> : <Copy size={13} />}
                </button>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-[var(--color-muted)] font-semibold uppercase tracking-wider">Patient Age</span>
                <span className="text-[var(--color-ink)] font-medium">{formData.age ? `${formData.age} yrs` : 'Not set'}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-[var(--color-muted)] font-semibold uppercase tracking-wider">Blood Group</span>
                <span className="text-[var(--color-ink)] font-medium">{formData.blood_group || 'Not set'}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-[var(--color-muted)] font-semibold uppercase tracking-wider">Access Level</span>
                <span className="text-[var(--color-primary)] font-semibold capitalize">{role}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
